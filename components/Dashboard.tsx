"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Dashboard as Data } from "@/lib/queries";
import type { Severity } from "@/lib/types";
import { change, compact, ms, pct, shortDate, usd } from "@/lib/format";
import TrendChart from "./TrendChart";
import Sparkline from "./Sparkline";

type Metric = "errorRate" | "p95_ms" | "requests" | "cost_usd";
const METRICS: { id: Metric; label: string; fmt: (v: number) => string }[] = [
  { id: "errorRate", label: "Error rate", fmt: (v) => pct(v, v < 0.01 ? 2 : 1) },
  { id: "p95_ms", label: "p95 latency", fmt: (v) => ms(v) },
  { id: "requests", label: "Requests", fmt: (v) => compact(v) },
  { id: "cost_usd", label: "Cost", fmt: (v) => usd(v) },
];

export default function Dashboard() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [metric, setMetric] = useState<Metric>("errorRate");
  const [search, setSearch] = useState(params.get("q") ?? "");

  const query = params.toString();
  const loading = loadedQuery !== query;

  // Filters live in the URL, so a filtered view can be bookmarked or shared.
  const setParam = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  };

  // Debounce the search box into the URL.
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get("q") ?? "") !== search) setParam({ q: search || null });
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/usage${query ? `?${query}` : ""}`, { signal: ctrl.signal })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? `Request failed (${r.status})`);
        setData(body);
        setError(null);
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadedQuery(query);
      });
    return () => ctrl.abort();
  }, [query]);

  const service = params.get("service");
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const filtered = Boolean(service || from || to || params.get("q"));

  const tableRows = useMemo(() => {
    if (!data) return [];
    const rank = { critical: 0, warning: 1, ok: 2 } as const;
    return [...data.perService].sort((a, b) => rank[a.status] - rank[b.status] || b.cost_usd - a.cost_usd);
  }, [data]);

  if (!data && error) return <ErrorBox message={error} />;
  if (!data) return <p className="text-sm text-ink-3">Loading…</p>;

  const { kpis, bounds } = data;
  const m = METRICS.find((x) => x.id === metric)!;

  return (
    <div className={`space-y-6 transition-opacity ${loading ? "opacity-60" : ""}`}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-wider text-good">Morning check</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Service health</h1>
          <p className="mt-1 text-sm text-ink-2">
            {data.services.length} services · {shortDate(bounds.min)} – {shortDate(bounds.max)}, {bounds.max.slice(0, 4)} ·
            &ldquo;recent&rdquo; means the last 7 days of the range you pick
          </p>
        </div>
        <a href="#data-notes" className="text-xs text-ink-3 underline decoration-dotted underline-offset-4 hover:text-ink-2">
          {data.dataNotes.length} data fixes applied
        </a>
      </header>

      {/* Filters: one row, above everything they affect */}
      <section aria-label="Filters" className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-3">
        <Field label="Service">
          <select
            value={service ?? ""}
            onChange={(e) => setParam({ service: e.target.value || null })}
            className="h-9 rounded-md border border-line bg-surface-2 px-2 text-sm"
          >
            <option value="">All services</option>
            {data.services.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="From">
          <input
            type="date"
            value={from}
            min={bounds.min}
            max={to || bounds.max}
            onChange={(e) => setParam({ from: e.target.value || null })}
            className="h-9 rounded-md border border-line bg-surface-2 px-2 text-sm"
          />
        </Field>
        <Field label="To">
          <input
            type="date"
            value={to}
            min={from || bounds.min}
            max={bounds.max}
            onChange={(e) => setParam({ to: e.target.value || null })}
            className="h-9 rounded-md border border-line bg-surface-2 px-2 text-sm"
          />
        </Field>
        <Field label="Search" grow>
          <input
            type="search"
            value={search}
            placeholder="Service or region, e.g. eu-west"
            onChange={(e) => setSearch(e.target.value)}
            className="h-9 w-full rounded-md border border-line bg-surface-2 px-2 text-sm placeholder:text-ink-3"
          />
        </Field>
        {filtered && (
          <button
            onClick={() => {
              setSearch("");
              router.replace(pathname, { scroll: false });
            }}
            className="h-9 rounded-md px-3 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink"
          >
            Reset
          </button>
        )}
      </section>

      {error && <ErrorBox message={error} />}

      {/* What the page points out on its own */}
      <section aria-label="Needs attention" className="rounded-xl border border-line bg-surface p-4">
        <h2 className="text-sm font-medium text-ink-2">Needs attention</h2>
        {data.insights.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm">
            <StatusBadge status="ok" />
            Nothing has got meaningfully worse in the last 7 days{filtered ? " for these filters" : ""}.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {data.insights.map((i) => (
              <li key={i.service + i.metric} className="flex flex-wrap items-start gap-x-3 gap-y-1 text-sm">
                <StatusBadge status={i.severity} />
                <button
                  onClick={() => setParam({ service: i.service })}
                  className="font-mono font-medium hover:underline"
                  title="Show only this service"
                >
                  {i.service}
                </button>
                <span className="text-ink-2">{i.message}</span>
              </li>
            ))}
          </ul>
        )}
        {data.insights.length > 0 && (
          <p className="mt-3 text-xs text-ink-3">
            Flagged when the last 7 days are ≥1.5× the earlier days for error rate, ≥1.3× for p95, or ≥1.25× for daily cost.
          </p>
        )}
      </section>

      {/* Three numbers to decide from */}
      <section aria-label="Headline numbers" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label="Services needing attention"
          value={`${kpis.servicesFlagged} of ${kpis.servicesInView}`}
          note={kpis.servicesFlagged ? "see the list above" : "all steady"}
          tone={kpis.servicesFlagged ? "critical" : "good"}
        />
        <Kpi
          label="Error rate · last 7 days"
          value={pct(kpis.recent?.errorRate ?? kpis.total.errorRate)}
          delta={change(kpis.recent?.errorRate, kpis.baseline?.errorRate)}
          note={kpis.baseline ? `was ${pct(kpis.baseline.errorRate)} before ${shortDate(kpis.recentFrom)}` : "range too short to compare"}
          higherIsWorse
        />
        <Kpi
          label="p95 latency · last 7 days"
          value={ms(kpis.recent?.p95_ms ?? kpis.total.p95_ms)}
          delta={change(kpis.recent?.p95_ms, kpis.baseline?.p95_ms)}
          note={kpis.baseline ? `was ${ms(kpis.baseline.p95_ms)} · traffic-weighted` : "traffic-weighted average of daily p95"}
          higherIsWorse
        />
        <Kpi
          label="Spend in range"
          value={usd(kpis.totalCost)}
          note={`${usd(kpis.total.costPerDay)}/day · ${usd(kpis.total.costPerMillion, 2)} per 1M requests`}
          delta={change(kpis.recent?.costPerDay, kpis.baseline?.costPerDay)}
          deltaLabel="per day"
          higherIsWorse
        />
      </section>

      {/* Daily trend */}
      <section aria-label="Daily trend" className="rounded-xl border border-line bg-surface p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink-2">
            {m.label} per day · {service ?? (params.get("q") ? "matching services" : "all services")}
          </h2>
          <div role="tablist" className="flex rounded-md border border-line p-0.5">
            {METRICS.map((x) => (
              <button
                key={x.id}
                role="tab"
                aria-selected={metric === x.id}
                onClick={() => setMetric(x.id)}
                className={`rounded px-2.5 py-1 text-xs ${metric === x.id ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink-2"}`}
              >
                {x.label}
              </button>
            ))}
          </div>
        </div>
        <TrendChart
          label={m.label}
          format={m.fmt}
          recentFrom={kpis.recentFrom}
          points={data.daily.map((d) => ({ date: d.date, value: d[metric] }))}
        />
        {metric === "p95_ms" && !service && (
          <p className="mt-1 text-xs text-ink-3">Across services this is a traffic-weighted average of each service&apos;s daily p95, not a true p95. Pick a service for its own number.</p>
        )}
      </section>

      {/* Per-service table */}
      <section aria-label="Services" className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[820px] text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-ink-3">
              <th className="px-4 py-2.5 font-normal">Service</th>
              <th className="px-3 py-2.5 font-normal">Status</th>
              <th className="px-3 py-2.5 text-right font-normal">Requests</th>
              <th className="px-3 py-2.5 text-right font-normal">Error rate</th>
              <th className="px-3 py-2.5 font-normal">Daily error rate</th>
              <th className="px-3 py-2.5 text-right font-normal">p95</th>
              <th className="px-3 py-2.5 text-right font-normal">Cost</th>
              <th className="px-4 py-2.5 text-right font-normal">$ / 1M req</th>
            </tr>
          </thead>
          <tbody>
            {tableRows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-6 text-center text-ink-3">
                  No services match these filters.
                </td>
              </tr>
            )}
            {tableRows.map((s) => (
              <tr
                key={s.service}
                onClick={() => setParam({ service: service === s.service ? null : s.service })}
                className={`cursor-pointer border-b border-line/60 last:border-0 hover:bg-surface-2 ${service === s.service ? "bg-surface-2" : ""}`}
              >
                <td className="px-4 py-2.5">
                  <div className="font-mono">{s.service}</div>
                  <div className="text-xs text-ink-3">
                    {s.region}
                    {s.days < data.daily.length ? ` · ${data.daily.length - s.days} day(s) missing` : ""}
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <StatusBadge status={s.status} />
                </td>
                <td className="px-3 py-2.5 text-right font-mono">{compact(s.requests)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{pct(s.errorRate)}</td>
                <td className="px-3 py-2.5">
                  <Sparkline values={s.spark.map((p) => p.errorRate)} alert={s.status === "critical"} />
                </td>
                <td className="px-3 py-2.5 text-right font-mono">{ms(s.p95_ms)}</td>
                <td className="px-3 py-2.5 text-right font-mono">
                  {usd(s.cost_usd)}
                  <div className="text-xs text-ink-3">{pct(s.costShare, 0)} of spend</div>
                </td>
                <td className="px-4 py-2.5 text-right font-mono">{usd(s.costPerMillion, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* What we did to the data */}
      <section id="data-notes" aria-label="Data notes" className="rounded-xl border border-line bg-surface p-4">
        <h2 className="text-sm font-medium text-ink-2">Data notes</h2>
        <p className="mt-1 text-xs text-ink-3">
          The raw file had a few rough edges. This is everything we changed before the numbers above were computed.
        </p>
        <ul className="mt-3 divide-y divide-line/60 text-sm">
          {data.dataNotes.map((n, i) => (
            <li key={i} className="grid gap-1 py-2 sm:grid-cols-[110px_130px_1fr]">
              <span className="font-mono text-xs text-ink-3">{n.date ?? "—"}</span>
              <span className="font-mono text-xs">{n.service ?? "—"}</span>
              <span>
                <span className="text-ink-2">{n.detail}.</span> <span className="text-ink">{n.action}.</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Field({ label, children, grow }: { label: string; children: React.ReactNode; grow?: boolean }) {
  return (
    <label className={`flex flex-col gap-1 ${grow ? "min-w-[200px] flex-1" : ""}`}>
      <span className="text-xs text-ink-3">{label}</span>
      {children}
    </label>
  );
}

function Kpi({
  label,
  value,
  note,
  delta,
  deltaLabel,
  higherIsWorse,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  delta?: number | null;
  deltaLabel?: string;
  higherIsWorse?: boolean;
  tone?: "good" | "critical";
}) {
  // Only call out moves bigger than ±5%; smaller ones are day-to-day noise here.
  const notable = delta != null && Math.abs(delta) >= 0.05;
  const worse = notable && (higherIsWorse ? delta! > 0 : delta! < 0);
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-2">
        <span className={`text-2xl font-semibold tracking-tight ${tone === "critical" ? "text-critical" : tone === "good" ? "text-good" : ""}`}>
          {value}
        </span>
        {delta != null && (
          <span className={`font-mono text-xs ${!notable ? "text-ink-3" : worse ? "text-critical" : "text-good"}`}>
            {Math.round(delta * 100) === 0 ? "±0%" : `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta * 100).toFixed(0)}%`}
            {deltaLabel ? ` ${deltaLabel}` : ""}
          </span>
        )}
      </div>
      {note && <div className="mt-1 text-xs text-ink-3">{note}</div>}
    </div>
  );
}

function StatusBadge({ status }: { status: Severity | "ok" }) {
  const s = {
    critical: { icon: "●", text: "Critical", cls: "text-critical border-critical/40" },
    warning: { icon: "▲", text: "Watch", cls: "text-warning border-warning/40" },
    ok: { icon: "✓", text: "OK", cls: "text-good border-good/40" },
  }[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${s.cls}`}>
      <span aria-hidden>{s.icon}</span>
      {s.text}
    </span>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="rounded-xl border border-critical/40 bg-critical/10 p-3 text-sm text-ink">
      {message}
    </div>
  );
}
