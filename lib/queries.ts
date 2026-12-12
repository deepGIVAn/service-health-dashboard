import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { detectInsights, RECENT_DAYS } from "./insights";
import type { DataIssue, Severity, UsageRow } from "./types";

export type Filters = { service: string | null; from: string | null; to: string | null; q: string | null };

export class BadRequest extends Error {}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads and validates query-string filters. Throws BadRequest with a readable message. */
export function parseFilters(params: URLSearchParams, knownServices: string[]): Filters {
  const pick = (k: string) => params.get(k)?.trim() || null;
  const f: Filters = { service: pick("service"), from: pick("from"), to: pick("to"), q: pick("q") };
  if (f.service && !knownServices.includes(f.service))
    throw new BadRequest(`Unknown service "${f.service}". Known: ${knownServices.join(", ")}`);
  for (const k of ["from", "to"] as const)
    if (f[k] && (!DATE.test(f[k]!) || Number.isNaN(Date.parse(f[k]!))))
      throw new BadRequest(`"${k}" must be a date like 2026-10-01`);
  if (f.from && f.to && f.from > f.to) throw new BadRequest('"from" must be on or before "to"');
  if (f.q && f.q.length > 100) throw new BadRequest('"q" is too long');
  return f;
}

export function listServices(db: DatabaseSync): string[] {
  return (db.prepare("SELECT DISTINCT service FROM usage ORDER BY service").all() as { service: string }[]).map(
    (r) => r.service,
  );
}

export function getDashboard(db: DatabaseSync, f: Filters) {
  const services = listServices(db);
  const bounds = db.prepare("SELECT MIN(date) AS min, MAX(date) AS max FROM usage").get() as { min: string; max: string };

  // Build one WHERE clause shared by every query below.
  const where: string[] = [];
  const args: SQLInputValue[] = [];
  const add = (clause: string, ...values: SQLInputValue[]) => {
    where.push(clause);
    args.push(...values);
  };
  if (f.service) add("service = ?", f.service);
  if (f.from) add("date >= ?", f.from);
  if (f.to) add("date <= ?", f.to);
  if (f.q) add("(service LIKE ? OR region LIKE ?)", `%${f.q}%`, `%${f.q}%`);
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // p95 can't be summed; we use a request-weighted mean of daily p95s and say so in the UI.
  const p95Expr = "SUM(p95_ms * requests) / NULLIF(SUM(CASE WHEN p95_ms IS NOT NULL THEN requests END), 0)";

  const perService = db
    .prepare(
      `SELECT service, MIN(region) AS region, COUNT(*) AS days,
              SUM(requests) AS requests, SUM(errors) AS errors,
              ${p95Expr} AS p95_ms, SUM(cost_usd) AS cost_usd
       FROM usage ${w} GROUP BY service ORDER BY service`,
    )
    .all(...args) as { service: string; region: string; days: number; requests: number; errors: number; p95_ms: number | null; cost_usd: number }[];

  const daily = db
    .prepare(
      `SELECT date, SUM(requests) AS requests, SUM(errors) AS errors,
              ${p95Expr} AS p95_ms, SUM(cost_usd) AS cost_usd, COUNT(*) AS services
       FROM usage ${w} GROUP BY date ORDER BY date`,
    )
    .all(...args) as { date: string; requests: number; errors: number; p95_ms: number | null; cost_usd: number; services: number }[];

  const rows = db.prepare(`SELECT * FROM usage ${w} ORDER BY date`).all(...args) as UsageRow[];
  const insights = detectInsights(rows);

  // Headline numbers: last 7 days of the range vs the days before it.
  const recentFrom = daily.length > RECENT_DAYS ? daily[daily.length - RECENT_DAYS].date : null;
  const split = (pred: (d: string) => boolean) => {
    const xs = daily.filter((d) => pred(d.date));
    const req = xs.reduce((t, d) => t + d.requests, 0);
    const err = xs.reduce((t, d) => t + d.errors, 0);
    const cost = xs.reduce((t, d) => t + d.cost_usd, 0);
    const pReq = rows.filter((r) => pred(r.date) && r.p95_ms !== null);
    const pDen = pReq.reduce((t, r) => t + r.requests, 0);
    return {
      days: xs.length,
      requests: req,
      errorRate: req ? err / req : null,
      p95_ms: pDen ? pReq.reduce((t, r) => t + r.p95_ms! * r.requests, 0) / pDen : null,
      costPerDay: xs.length ? cost / xs.length : null,
      costPerMillion: req ? (cost / req) * 1e6 : null,
    };
  };
  const total = split(() => true);
  const recent = recentFrom ? split((d) => d >= recentFrom) : null;
  const baseline = recentFrom ? split((d) => d < recentFrom) : null;

  const totalCost = daily.reduce((t, d) => t + d.cost_usd, 0);
  const flagged = new Set(insights.map((i) => i.service));

  // Per-service daily error rate for sparklines.
  const spark = new Map<string, { date: string; errorRate: number; p95_ms: number | null }[]>();
  for (const r of rows)
    spark.set(r.service, [...(spark.get(r.service) ?? []), { date: r.date, errorRate: r.errors / r.requests, p95_ms: r.p95_ms }]);

  const notes = db
    .prepare("SELECT kind, date, service, detail, action FROM data_issues ORDER BY date, service")
    .all() as DataIssue[];

  return {
    filters: f,
    services,
    bounds,
    kpis: {
      totalCost,
      total,
      recent,
      baseline,
      recentFrom,
      servicesFlagged: flagged.size,
      servicesInView: perService.length,
    },
    perService: perService.map((s) => ({
      ...s,
      errorRate: s.requests ? s.errors / s.requests : 0,
      costPerMillion: s.requests ? (s.cost_usd / s.requests) * 1e6 : 0,
      costShare: totalCost ? s.cost_usd / totalCost : 0,
      status: (insights.find((i) => i.service === s.service)?.severity ?? "ok") as Severity | "ok",
      spark: spark.get(s.service) ?? [],
    })),
    daily: daily.map((d) => ({ ...d, errorRate: d.requests ? d.errors / d.requests : 0 })),
    insights,
    dataNotes: notes,
  };
}

export type Dashboard = ReturnType<typeof getDashboard>;
