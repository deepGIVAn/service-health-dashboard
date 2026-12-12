import { shortDate } from "./format";
import type { Insight, UsageRow } from "./types";

export const RECENT_DAYS = 7;
const MIN_BASELINE_DAYS = 5;

/** Thresholds are deliberately simple so an ops lead can reason about them. */
export const RULES = {
  error_rate: { warn: 1.5, critical: 2, minAbsDelta: 0.001 }, // +0.1 percentage points at least
  p95_ms: { warn: 1.3, critical: 2 },
  cost: { warn: 1.25, critical: Infinity },
} as const;

/**
 * Compares each service's last 7 days with the days before them (inside the
 * selected range) and returns the ones that got meaningfully worse, worst first.
 */
export function detectInsights(rows: UsageRow[]): Insight[] {
  const byService = new Map<string, UsageRow[]>();
  for (const r of rows) byService.set(r.service, [...(byService.get(r.service) ?? []), r]);

  const out: Insight[] = [];
  for (const [service, list] of byService) {
    const days = [...list].sort((a, b) => a.date.localeCompare(b.date));
    if (days.length < RECENT_DAYS + MIN_BASELINE_DAYS) continue;
    const recent = days.slice(-RECENT_DAYS);
    const base = days.slice(0, -RECENT_DAYS);

    // error rate
    const er = (xs: UsageRow[]) => sum(xs, (x) => x.errors) / Math.max(1, sum(xs, (x) => x.requests));
    const erRecent = er(recent);
    const erBase = er(base);
    if (erBase > 0) {
      const ratio = erRecent / erBase;
      if (ratio >= RULES.error_rate.warn && erRecent - erBase >= RULES.error_rate.minAbsDelta) {
        const since = streakStart(days, (d) => d.errors / d.requests >= erBase * RULES.error_rate.warn);
        out.push({
          service,
          metric: "error_rate",
          severity: ratio >= RULES.error_rate.critical ? "critical" : "warning",
          recent: erRecent,
          baseline: erBase,
          ratio,
          since,
          message: `Error rate ${pct(erRecent)} over the last ${RECENT_DAYS} days, up from ${pct(erBase)} (${ratio.toFixed(1)}×)${since ? `, elevated since ${shortDate(since)}` : ""}.`,
        });
      }
    }

    // p95 latency: traffic-weighted, same as the headline numbers; days without a p95 are skipped
    const p95 = (xs: UsageRow[]) => {
      const known = xs.filter((x) => x.p95_ms !== null);
      return sum(known, (x) => x.p95_ms! * x.requests) / Math.max(1, sum(known, (x) => x.requests));
    };
    const pRecent = p95(recent);
    const pBase = p95(base);
    if (pBase > 0 && pRecent > 0) {
      const ratio = pRecent / pBase;
      if (ratio >= RULES.p95_ms.warn) {
        const since = streakStart(days, (d) => d.p95_ms === null || d.p95_ms >= pBase * RULES.p95_ms.warn);
        out.push({
          service,
          metric: "p95_ms",
          severity: ratio >= RULES.p95_ms.critical ? "critical" : "warning",
          recent: pRecent,
          baseline: pBase,
          ratio,
          since,
          message: `p95 latency ${Math.round(pRecent)} ms over the last ${RECENT_DAYS} days, up from ${Math.round(pBase)} ms (${ratio.toFixed(1)}×)${since ? `, slow since ${shortDate(since)}` : ""}.`,
        });
      }
    }

    // cost per day
    const cRecent = mean(recent.map((x) => x.cost_usd));
    const cBase = mean(base.map((x) => x.cost_usd));
    if (cBase > 0 && cRecent / cBase >= RULES.cost.warn) {
      out.push({
        service,
        metric: "cost",
        severity: "warning",
        recent: cRecent,
        baseline: cBase,
        ratio: cRecent / cBase,
        since: null,
        message: `Spending $${cRecent.toFixed(0)}/day over the last ${RECENT_DAYS} days, up from $${cBase.toFixed(0)}/day.`,
      });
    }
  }

  const rank = { critical: 0, warning: 1 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.ratio - a.ratio);
}

/** Walks back from the latest day; returns the first day of the unbroken run where `bad` holds. */
export function streakStart(days: UsageRow[], bad: (d: UsageRow) => boolean): string | null {
  let start: string | null = null;
  for (let i = days.length - 1; i >= 0; i--) {
    if (!bad(days[i])) break;
    start = days[i].date;
  }
  return start;
}

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((t, x) => t + f(x), 0);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
