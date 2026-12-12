import type { DataIssue, UsageRow } from "./types";

/** Bump when the cleaning rules change, so existing databases get rebuilt. */
export const CLEANER_VERSION = "2";

/**
 * Turns the raw service-usage.json array into rows we can trust, and records
 * every change we made so the dashboard can show it.
 *
 * Steps, in order:
 *  1. Drop rows that are not usable at all (bad date, missing numbers).
 *  2. Normalise service names (trim + lowercase).
 *  3. Drop exact duplicates.
 *  4. Resolve two different rows claiming the same service + day. If one of
 *     them looks like a service that is missing that day, move it there;
 *     otherwise keep the row that fits the service's normal volume.
 *  5. Fix values: negative cost (sign flip), null p95 (kept, flagged),
 *     errors > requests (dropped).
 *  6. Report days a service has no data for.
 */
export function cleanRecords(raw: unknown): { rows: UsageRow[]; issues: DataIssue[] } {
  const issues: DataIssue[] = [];
  if (!Array.isArray(raw)) throw new Error("Expected an array of usage records");

  // 1 + 2: shape check and name normalisation
  let rows: UsageRow[] = [];
  const renamed = new Map<UsageRow, { raw: string; issue: DataIssue }>();
  raw.forEach((r, i) => {
    const row = parseRow(r);
    if (!row) {
      issues.push({
        kind: "invalid_row",
        date: null,
        service: null,
        detail: `Record #${i} is missing a valid date, service or numeric field: ${JSON.stringify(r)}`,
        action: "Dropped",
      });
      return;
    }
    const normalised = row.service.trim().toLowerCase();
    if (normalised !== row.service) {
      const issue: DataIssue = {
        kind: "service_name_normalised",
        date: row.date,
        service: normalised,
        detail: `Service written as "${row.service}"`,
        action: `Treated as "${normalised}"`,
      };
      issues.push(issue);
      renamed.set(row, { raw: row.service, issue });
      row.service = normalised;
    }
    rows.push(row);
  });

  // 3: exact duplicates
  const seen = new Set<string>();
  rows = rows.filter((r) => {
    const key = JSON.stringify([r.date, r.service, r.region, r.requests, r.errors, r.p95_ms, r.cost_usd]);
    if (seen.has(key)) {
      issues.push({
        kind: "duplicate_row",
        date: r.date,
        service: r.service,
        detail: "Identical row appears twice",
        action: "Kept one copy",
      });
      return false;
    }
    seen.add(key);
    return true;
  });

  // 4: two different rows for the same service + day
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const services = canonicalServices(rows, dates.length);
  const medianRequests = new Map<string, number>();
  for (const s of services) medianRequests.set(s, median(rows.filter((r) => r.service === s).map((r) => r.requests)));

  const byKey = new Map<string, UsageRow[]>();
  for (const r of rows) {
    const k = `${r.date}|${r.service}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  for (const [key, group] of byKey) {
    if (group.length < 2) continue;
    const [date, service] = key.split("|");
    const own = medianRequests.get(service) ?? median(group.map((g) => g.requests));
    // keep the row closest to this service's normal volume, re-examine the rest
    group.sort((a, b) => distance(a.requests, own) - distance(b.requests, own));
    for (const extra of group.slice(1)) {
      const home = services.find(
        (s) =>
          s !== service &&
          !byKey.has(`${date}|${s}`) &&
          distance(extra.requests, medianRequests.get(s)!) < 0.35 &&
          regionOf(rows, s) === extra.region,
      );
      if (home) {
        // if this row was also renamed, one note telling the whole story is clearer than two
        const r = renamed.get(extra);
        if (r) issues.splice(issues.indexOf(r.issue), 1);
        issues.push({
          kind: "mislabelled_service",
          date,
          service: home,
          detail: `A second ${service} row, labelled "${r?.raw ?? service}" (${extra.requests.toLocaleString("en-US")} requests, normally ~${Math.round(own).toLocaleString("en-US")}) matches ${home}'s volume and region, and ${home} has no row that day`,
          action: `Re-assigned to ${home}`,
        });
        extra.service = home;
        byKey.set(`${date}|${home}`, [extra]);
      } else {
        issues.push({
          kind: "conflicting_row",
          date,
          service,
          detail: `Two different rows for the same day (${extra.requests} vs ${group[0].requests} requests)`,
          action: "Kept the row closest to the service's normal volume",
        });
        rows = rows.filter((r) => r !== extra);
      }
    }
  }

  // 5: value fixes
  rows = rows.filter((r) => {
    if (r.errors > r.requests) {
      issues.push({
        kind: "errors_exceed_requests",
        date: r.date,
        service: r.service,
        detail: `${r.errors} errors out of ${r.requests} requests`,
        action: "Dropped",
      });
      return false;
    }
    if (r.cost_usd < 0) {
      issues.push({
        kind: "negative_cost",
        date: r.date,
        service: r.service,
        detail: `Cost recorded as ${r.cost_usd}`,
        action: `Read as $${Math.abs(r.cost_usd)} (the size fits the days around it; looks like a sign flip)`,
      });
      r.cost_usd = Math.abs(r.cost_usd);
    }
    if (r.p95_ms === null) {
      issues.push({
        kind: "missing_p95",
        date: r.date,
        service: r.service,
        detail: "No p95 latency reported",
        action: "Row kept; that day is left out of latency averages",
      });
    }
    return true;
  });

  // 6: gaps
  const present = new Set(rows.map((r) => `${r.date}|${r.service}`));
  for (const s of services)
    for (const d of dates)
      if (!present.has(`${d}|${s}`))
        issues.push({
          kind: "missing_day",
          date: d,
          service: s,
          detail: "No data for this day",
          action: "Left as a gap (not filled in); totals for this service cover one day fewer",
        });

  rows.sort((a, b) => (a.date === b.date ? a.service.localeCompare(b.service) : a.date.localeCompare(b.date)));
  return { rows, issues };
}

function parseRow(r: unknown): UsageRow | null {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const date = typeof o.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null;
  const service = typeof o.service === "string" && o.service.trim() ? o.service : null;
  const requests = num(o.requests);
  const errors = num(o.errors);
  const cost = num(o.cost_usd);
  if (!date || !service || requests === null || errors === null || cost === null) return null;
  if (requests < 0 || errors < 0) return null;
  return {
    date,
    service,
    region: typeof o.region === "string" ? o.region : "unknown",
    requests,
    errors,
    p95_ms: num(o.p95_ms),
    cost_usd: cost,
  };
}

/** Services that show up on at least half the days — filters out one-off typos. */
function canonicalServices(rows: UsageRow[], dayCount: number): string[] {
  const days = new Map<string, Set<string>>();
  for (const r of rows) days.set(r.service, (days.get(r.service) ?? new Set()).add(r.date));
  return [...days].filter(([, d]) => d.size >= dayCount / 2).map(([s]) => s).sort();
}

function regionOf(rows: UsageRow[], service: string) {
  return rows.find((r) => r.service === service)?.region;
}

/** Relative distance, e.g. 0.2 = 20% away. */
function distance(value: number, reference: number) {
  return reference === 0 ? Infinity : Math.abs(value - reference) / reference;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
