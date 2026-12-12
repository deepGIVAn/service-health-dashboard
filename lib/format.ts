export const pct = (x: number | null | undefined, digits = 2) => (x == null ? "—" : `${(x * 100).toFixed(digits)}%`);
export const ms = (x: number | null | undefined) => (x == null ? "—" : `${Math.round(x).toLocaleString("en-US")} ms`);
export const usd = (x: number | null | undefined, digits = 0) =>
  x == null ? "—" : `$${x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const compact = (x: number | null | undefined) =>
  x == null ? "—" : Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(x);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-10-22" -> "Oct 22" without timezone surprises. */
export const shortDate = (d: string | null | undefined) => {
  if (!d) return "—";
  const [, m, day] = d.split("-").map(Number);
  return `${MONTHS[m - 1]} ${day}`;
};

/** Relative change, e.g. 0.25 = +25%. */
export const change = (now: number | null | undefined, before: number | null | undefined) =>
  now == null || before == null || before === 0 ? null : now / before - 1;
