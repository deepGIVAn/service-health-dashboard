"use client";

import { useEffect, useRef, useState } from "react";
import { shortDate } from "@/lib/format";

type Point = { date: string; value: number | null };

/**
 * Single-series daily line with a shaded "last 7 days" band and a hover
 * crosshair. Gaps (null) break the line instead of being drawn as zero.
 */
export default function TrendChart({
  points,
  format,
  recentFrom,
  label,
}: {
  points: Point[];
  format: (v: number) => string;
  recentFrom: string | null;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const h = 220;
  const pad = { l: 64, r: 16, t: 12, b: 28 };
  const iw = width - pad.l - pad.r;
  const ih = h - pad.t - pad.b;
  const vals = points.map((p) => p.value).filter((v): v is number => v != null);

  if (points.length === 0 || vals.length === 0)
    return (
      <div ref={ref} className="h-[220px] grid place-items-center text-sm text-ink-3">
        No data for these filters.
      </div>
    );

  const max = niceMax(Math.max(...vals));
  const x = (i: number) => pad.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);

  let d = "";
  points.forEach((p, i) => {
    if (p.value == null) return;
    const prev = points[i - 1];
    d += `${!prev || prev.value == null ? "M" : "L"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
  });

  const recentIdx = recentFrom ? points.findIndex((p) => p.date >= recentFrom) : -1;
  const labelEvery = Math.ceil(points.length / Math.max(2, Math.floor(iw / 70)));

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - pad.l) / iw) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, i)));
  };

  const hp = hover != null ? points[hover] : null;

  return (
    <div ref={ref} className="relative">
      <svg
        width={width}
        height={h}
        role="img"
        aria-label={`${label} per day`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        className="block touch-none"
      >
        {recentIdx > 0 && (
          <g>
            <rect x={x(recentIdx) - iw / (points.length - 1) / 2} y={pad.t} width={x(points.length - 1) - x(recentIdx) + iw / (points.length - 1) / 2} height={ih} fill="var(--series-soft)" />
            <text x={x(points.length - 1)} y={pad.t + 12} textAnchor="end" className="fill-ink-3 text-[11px]">
              last 7 days
            </text>
          </g>
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeDasharray={t ? "2 4" : undefined} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="fill-ink-3 text-[11px] font-mono">
              {format(t)}
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          i % labelEvery === 0 || i === points.length - 1 ? (
            <text key={p.date} x={x(i)} y={h - 8} textAnchor={i === points.length - 1 ? "end" : i === 0 ? "start" : "middle"} className="fill-ink-3 text-[11px]">
              {shortDate(p.date)}
            </text>
          ) : null,
        )}
        <path d={d} fill="none" stroke="var(--series)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hp && hp.value != null && (
          <g>
            <line x1={x(hover!)} x2={x(hover!)} y1={pad.t} y2={pad.t + ih} stroke="var(--text-3)" />
            <circle cx={x(hover!)} cy={y(hp.value)} r={4.5} fill="var(--series)" stroke="var(--surface)" strokeWidth={2} />
          </g>
        )}
      </svg>
      {hp && (
        <div
          className="pointer-events-none absolute top-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: Math.min(width - 150, Math.max(0, x(hover!) + 10)) }}
        >
          <div className="text-ink-3">{shortDate(hp.date)}</div>
          <div className="font-mono text-ink">{hp.value == null ? "no data" : format(hp.value)}</div>
        </div>
      )}
    </div>
  );
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(v));
  const n = v / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
