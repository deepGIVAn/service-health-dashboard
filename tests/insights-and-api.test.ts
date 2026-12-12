import { describe, expect, it } from "vitest";
import { detectInsights } from "../lib/insights";
import { getDb, openDb } from "../lib/db";
import { BadRequest, getDashboard, listServices, parseFilters } from "../lib/queries";
import type { UsageRow } from "../lib/types";

function series(service: string, days: number, at: (i: number) => Partial<UsageRow>): UsageRow[] {
  return Array.from({ length: days }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`,
    service,
    region: "x",
    requests: 10000,
    errors: 20,
    p95_ms: 100,
    cost_usd: 10,
    ...at(i),
  }));
}

describe("detectInsights", () => {
  it("stays quiet for a steady service", () => {
    expect(detectInsights(series("steady", 30, () => ({})))).toEqual([]);
  });

  it("flags a service whose errors and latency climbed, and says since when", () => {
    const rows = series("search", 30, (i) => (i >= 22 ? { errors: 100, p95_ms: 450 } : {}));
    const found = detectInsights(rows);
    expect(found.map((f) => [f.metric, f.severity])).toEqual([
      ["error_rate", "critical"],
      ["p95_ms", "critical"],
    ]);
    expect(found[0].since).toBe("2026-10-23");
  });

  it("ignores a tiny absolute rise even if the ratio looks big", () => {
    const rows = series("quiet", 30, (i) => ({ errors: i >= 23 ? 2 : 1 })); // 0.01% -> 0.02%
    expect(detectInsights(rows)).toEqual([]);
  });

  it("does not guess with too few days", () => {
    expect(detectInsights(series("short", 8, (i) => (i > 4 ? { errors: 500 } : {})))).toEqual([]);
  });
});

describe("API query layer on the real data", () => {
  const db = openDb(":memory:", "data/service-usage.json");
  const services = listServices(db);
  const all = getDashboard(db, { service: null, from: null, to: null, q: null });

  it("loads 8 services and 30 days into SQLite", () => {
    expect(services).toHaveLength(8);
    expect(all.daily).toHaveLength(30);
    expect(all.daily.every((d) => d.services === 8)).toBe(true);
  });

  it("points out search as the service getting worse", () => {
    expect(new Set(all.insights.map((i) => i.service))).toEqual(new Set(["search"]));
    expect(all.perService.find((s) => s.service === "search")!.status).toBe("critical");
  });

  it("filters by service and date range", () => {
    const d = getDashboard(db, { service: "ledger", from: "2026-10-10", to: "2026-10-12", q: null });
    expect(d.perService.map((s) => s.service)).toEqual(["ledger"]);
    expect(d.daily.map((x) => x.date)).toEqual(["2026-10-10", "2026-10-11", "2026-10-12"]);
  });

  it("searches service and region names", () => {
    const d = getDashboard(db, { service: null, from: null, to: null, q: "eu-west" });
    expect(d.perService.map((s) => s.service)).toEqual(["reports"]);
  });

  it("rejects bad filters with a clear message", () => {
    const p = (qs: string) => parseFilters(new URLSearchParams(qs), services);
    expect(() => p("service=nope")).toThrow(BadRequest);
    expect(() => p("from=10/01/2026")).toThrow(/date like/);
    expect(() => p("from=2026-10-20&to=2026-10-01")).toThrow(/on or before/);
    expect(p("service=search&from=2026-10-01")).toMatchObject({ service: "search", from: "2026-10-01" });
  });
});

describe("database location", () => {
  it("falls back to the temp dir when the project folder is not writable (e.g. Vercel)", () => {
    // a path *inside a file* can never be created: same failure as a read-only filesystem
    process.env.USAGE_DB = "data/service-usage.json/usage.db";
    try {
      expect(listServices(getDb())).toHaveLength(8);
    } finally {
      delete process.env.USAGE_DB;
    }
  });
});
