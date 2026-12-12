import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanRecords } from "../lib/clean";

const row = (over: Record<string, unknown> = {}) => ({
  date: "2026-10-01",
  service: "auth-api",
  region: "ap-south-1",
  requests: 1000,
  errors: 10,
  p95_ms: 100 as number | null,
  cost_usd: 5,
  ...over,
});

/** A small, healthy two-service dataset over `days` days. */
function base(days = 6) {
  const out = [];
  for (let d = 1; d <= days; d++) {
    const date = `2026-10-0${d}`;
    out.push(row({ date, service: "auth-api", requests: 1000 }));
    out.push(row({ date, service: "gateway", region: "us-east-1", requests: 50000 }));
  }
  return out;
}

describe("cleanRecords", () => {
  it("passes clean data through untouched", () => {
    const { rows, issues } = cleanRecords(base());
    expect(rows).toHaveLength(12);
    expect(issues).toEqual([]);
  });

  it("drops exact duplicates", () => {
    const data = base();
    data.push({ ...data[0] });
    const { rows, issues } = cleanRecords(data);
    expect(rows).toHaveLength(12);
    expect(issues.map((i) => i.kind)).toEqual(["duplicate_row"]);
  });

  it("normalises service-name casing and whitespace", () => {
    const data = base();
    data[0].service = "  Auth-API ";
    const { rows, issues } = cleanRecords(data);
    expect(new Set(rows.map((r) => r.service))).toEqual(new Set(["auth-api", "gateway"]));
    expect(issues[0].kind).toBe("service_name_normalised");
  });

  it("re-assigns a mislabelled row to the service that is missing that day", () => {
    const data = base().filter((r) => !(r.date === "2026-10-03" && r.service === "gateway"));
    // gateway-sized row, wrongly labelled as auth-api, in gateway's region
    data.push(row({ date: "2026-10-03", service: "Auth-API", region: "us-east-1", requests: 51000 }));
    const { rows, issues } = cleanRecords(data);
    const day3 = rows.filter((r) => r.date === "2026-10-03");
    expect(day3.map((r) => [r.service, r.requests])).toEqual([
      ["auth-api", 1000],
      ["gateway", 51000],
    ]);
    expect(issues.some((i) => i.kind === "mislabelled_service" && i.service === "gateway")).toBe(true);
    expect(issues.some((i) => i.kind === "missing_day")).toBe(false);
    // one note for the row, not a "renamed" note plus a "re-assigned" note
    expect(issues.filter((i) => i.date === "2026-10-03").map((i) => i.kind)).toEqual(["mislabelled_service"]);
  });

  it("keeps the row that fits when two rows conflict and nothing is missing", () => {
    const data = base();
    data.push(row({ date: "2026-10-02", service: "auth-api", requests: 9000 }));
    const { rows, issues } = cleanRecords(data);
    expect(rows.find((r) => r.date === "2026-10-02" && r.service === "auth-api")!.requests).toBe(1000);
    expect(issues.map((i) => i.kind)).toEqual(["conflicting_row"]);
  });

  it("flips a negative cost and keeps rows with no p95", () => {
    const data = base();
    data[2].cost_usd = -7.5;
    data[4].p95_ms = null;
    const { rows, issues } = cleanRecords(data);
    expect(rows.every((r) => r.cost_usd >= 0)).toBe(true);
    expect(rows.filter((r) => r.p95_ms === null)).toHaveLength(1);
    expect(issues.map((i) => i.kind).sort()).toEqual(["missing_p95", "negative_cost"]);
  });

  it("drops unusable rows and impossible ones", () => {
    const data: unknown[] = base();
    data.push({ date: "Oct 3", service: "auth-api", requests: 1, errors: 0, cost_usd: 1 });
    data.push(row({ date: "2026-10-04", service: "auth-api", requests: "lots" }));
    data.push(null);
    const { rows, issues } = cleanRecords(data);
    expect(rows).toHaveLength(12);
    expect(issues.filter((i) => i.kind === "invalid_row")).toHaveLength(3);
  });

  it("drops a row reporting more errors than requests", () => {
    const data = base();
    data[0].errors = 5000;
    const { rows, issues } = cleanRecords(data);
    expect(rows).toHaveLength(11);
    expect(issues.map((i) => i.kind).sort()).toEqual(["errors_exceed_requests", "missing_day"]);
  });

  it("reports days a service has no data for", () => {
    const data = base().filter((r) => !(r.date === "2026-10-05" && r.service === "auth-api"));
    const { issues } = cleanRecords(data);
    expect(issues).toMatchObject([{ kind: "missing_day", date: "2026-10-05", service: "auth-api" }]);
  });

  it("handles every rough edge in the real service-usage.json", () => {
    const raw = JSON.parse(readFileSync("data/service-usage.json", "utf8"));
    const { rows, issues } = cleanRecords(raw);
    // 30 days x 8 services, every slot filled exactly once
    expect(rows).toHaveLength(240);
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.service, (counts.get(r.service) ?? 0) + 1);
    expect([...counts.values()]).toEqual(Array(8).fill(30));
    expect(rows.some((r) => r.service !== r.service.toLowerCase())).toBe(false);
    expect(rows.every((r) => r.cost_usd >= 0)).toBe(true);
    // the stray "Payments-API" row is web-gateway's missing Oct 19
    const wg19 = rows.find((r) => r.service === "web-gateway" && r.date === "2026-10-19");
    expect(wg19?.requests).toBe(588035);
    expect(issues.map((i) => i.kind).sort()).toEqual([
      "duplicate_row",
      "mislabelled_service",
      "missing_p95",
      "missing_p95",
      "negative_cost",
    ]);
  });
});
