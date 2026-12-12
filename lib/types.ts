/** One cleaned day of usage for one service. */
export type UsageRow = {
  date: string; // YYYY-MM-DD
  service: string;
  region: string;
  requests: number;
  errors: number;
  p95_ms: number | null; // null = not reported that day; excluded from latency maths
  cost_usd: number;
};

export type IssueKind =
  | "invalid_row"
  | "service_name_normalised"
  | "duplicate_row"
  | "mislabelled_service"
  | "conflicting_row"
  | "negative_cost"
  | "missing_p95"
  | "errors_exceed_requests"
  | "missing_day";

/** Something we noticed in the raw file and what we did about it. */
export type DataIssue = {
  kind: IssueKind;
  date: string | null;
  service: string | null;
  detail: string;
  action: string;
};

export type Severity = "critical" | "warning";

export type Insight = {
  service: string;
  metric: "error_rate" | "p95_ms" | "cost";
  severity: Severity;
  recent: number;
  baseline: number;
  ratio: number;
  since: string | null; // first day of the current bad streak
  message: string;
};
