# Service health: a morning dashboard

Thirty days of usage for eight services, turned into the page an operations lead opens first.
It answers three questions in under a minute: **is anything getting worse, how bad is it, and what is it costing?**

Built with Next.js 16 (App Router) and SQLite (Node's built-in `node:sqlite`, so there is no native module to compile).

## Run it

Requires **Node 22.13 or newer**.

```bash
npm install && npm run dev
```

Open http://localhost:3000. On first request the app cleans `data/service-usage.json` and loads it into `data/usage.db`.
It rebuilds the database by itself if the JSON file or the cleaning rules change.
On read-only hosts such as Vercel, the database goes in the system temp folder instead. It's rebuilt from the JSON, so nothing is lost.

Live: https://service-health-dashboard-omega.vercel.app

```bash
npm test          # 20 tests: data cleaning, insight rules, API filters, DB fallback
npm run build     # production build (type-checks too)
npm run db:reset  # delete the local database; it is rebuilt on the next request
```

## What's on the page

| Section | Why it's there |
|---|---|
| **Needs attention** | The page points out problems on its own. Each service's last 7 days are compared with the days before them, and the page says when the problem started. Right now: **search** error rate is 0.69% → 2.70% and p95 is 273 → 1105 ms, both since Oct 22. |
| **Four headline numbers** | Services needing attention · error rate (last 7 days vs before) · p95 latency (same) · spend in range with **$ per 1M requests**. |
| **Daily trend** | Error rate, p95, requests or cost per day, with the last-7-days window shaded and a hover readout. |
| **Services table** | Sorted by status, then cost. Shows error rate, a sparkline, p95, cost, share of spend and unit cost. Click a row to filter to it. |
| **Data notes** | Every fix made to the raw data, in plain words. |

Filters (service, date range, search by service or region) live in the URL, so a filtered view can be bookmarked or shared.

## The API

`GET /api/usage?service=&from=YYYY-MM-DD&to=YYYY-MM-DD&q=`. Every parameter is optional.

It returns `kpis`, `perService`, `daily`, `insights` and `dataNotes`. Bad input gets a `400` with a readable message, for example:

```
GET /api/usage?service=bogus  ->  400 {"error":"Unknown service \"bogus\". Known: auth-api, ..."}
```

Filtering and aggregation run in SQL. The trend rules are plain TypeScript (`lib/insights.ts`) so they're easy to test and tune.

## Rough edges in the data, and what I did

| Found | What I did |
|---|---|
| `payments-api` on **2026-10-12** appears twice, byte-for-byte | Kept one copy |
| A row labelled **`Payments-API`** on **2026-10-19** | This was the interesting one. Lower-casing it would make it a second payments-api row. But it has 588k requests (payments normally ~90k) and a 46 ms p95, which is web-gateway's profile. Web-gateway has **no row that day**, and the region matches. So I re-assigned it to web-gateway. Treating it as payments would have inflated that day's payments traffic about 7×. |
| `search` on **2026-10-09** has cost **-130.28** | Read as $130.28. The size matches the surrounding days, so it looks like a sign flip, not a refund. |
| `p95_ms` is **null** for media-resize (10-05) and auth-api (10-15) | Kept the rows (requests and cost are fine) and left those days out of latency averages, instead of counting them as 0 ms |
| Not present in this file, but handled | Malformed rows, `errors > requests`, missing days (reported as gaps, not filled in) |

After cleaning: exactly 240 rows, 8 services × 30 days, one row each. A test pins this down against the real file.

## Decisions worth knowing

- **p95 across services is an approximation.** You can't combine percentiles exactly from daily summaries. Where the page combines them, it uses a traffic-weighted mean of daily p95s and labels it that way. With one service selected, it's that service's own number.
- **"Recent" = the last 7 days of whatever range you pick.** The baseline is the days before that, so the comparison follows your date filter.
- **Alert thresholds are deliberately simple:** error rate ≥1.5× (and at least +0.1 percentage points, so tiny services don't trigger it), p95 ≥1.3×, daily cost ≥1.25×. They're printed on the page so nobody has to guess.

## How I checked it

- `npm test`: 20 tests. They cover each cleaning rule on small fixtures, plus one test against the real file that asserts 240 rows, 8 × 30 days, and web-gateway's Oct 19 recovered. They also cover the insight rules (steady, worsening, tiny change, too few days) the query layer (filters, search, validation errors), and the read-only-filesystem fallback.
- `npm run build`, `tsc` and `eslint` are clean.
- In the browser: the default view, service + date filters (the URL updates), search by region, the metric tabs, the hover tooltip, clicking a row, and mobile width.
- Three things I caught while checking and fixed:
  - The insight text and the headline p95 disagreed (a plain mean vs a traffic-weighted mean). Both now use the weighted mean.
  - The mislabelled row first produced two confusing notes (renamed, then re-assigned). It now produces one.
  - The API's `try/catch` was swallowing Next's build-time prerender signal. It now calls `await connection()` before querying.
  - The first Vercel deploy returned "Could not load usage data". Vercel's filesystem is read-only, so the database file couldn't be created next to the code. It now falls back to the temp folder, and a test covers that.

## What I'd change with more time

The baseline currently includes the first days of an incident. Search went bad on Oct 22, but Oct 22–23 sit in the "before" window, so the jump is slightly understated. I'd switch to a robust baseline (median of earlier days) plus a simple change-point check. That way "since when" and "how much worse" don't depend on where the 7-day window happens to fall.

## Layout

```
app/api/usage/route.ts   API route: validates filters, returns the dashboard payload
app/page.tsx             page shell
components/              Dashboard (client), TrendChart, Sparkline
lib/clean.ts             raw JSON -> trusted rows + a list of every fix
lib/insights.ts          "getting worse" rules
lib/db.ts                SQLite schema, seeding, connection
lib/queries.ts           filter parsing + SQL aggregation
tests/                   Vitest
data/service-usage.json  the provided data, unmodified
```
