import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLEANER_VERSION, cleanRecords } from "./clean";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usage (
  date      TEXT    NOT NULL,
  service   TEXT    NOT NULL,
  region    TEXT    NOT NULL,
  requests  INTEGER NOT NULL,
  errors    INTEGER NOT NULL,
  p95_ms    REAL,
  cost_usd  REAL    NOT NULL,
  PRIMARY KEY (service, date)
);
CREATE INDEX IF NOT EXISTS usage_date ON usage(date);
CREATE TABLE IF NOT EXISTS data_issues (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  kind    TEXT NOT NULL,
  date    TEXT,
  service TEXT,
  detail  TEXT NOT NULL,
  action  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Cleans the raw JSON and (re)loads it into the database in one transaction. */
export function ingest(db: DatabaseSync, rawJson: string) {
  const { rows, issues } = cleanRecords(JSON.parse(rawJson));
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM usage; DELETE FROM data_issues;");
    const insRow = db.prepare(
      "INSERT INTO usage (date, service, region, requests, errors, p95_ms, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const r of rows) insRow.run(r.date, r.service, r.region, r.requests, r.errors, r.p95_ms, r.cost_usd);
    const insIssue = db.prepare("INSERT INTO data_issues (kind, date, service, detail, action) VALUES (?, ?, ?, ?, ?)");
    for (const i of issues) insIssue.run(i.kind, i.date, i.service, i.detail, i.action);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('source_hash', ?)").run(hash(rawJson));
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { rows: rows.length, issues: issues.length };
}

export function openDb(file: string, sourceFile: string) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const raw = readFileSync(sourceFile, "utf8");
  const stored = db.prepare("SELECT value FROM meta WHERE key = 'source_hash'").get() as { value: string } | undefined;
  // seed on first run, and again whenever the JSON file or the cleaning rules change
  if (stored?.value !== hash(raw)) ingest(db, raw);
  return db;
}

const hash = (s: string) => createHash("sha256").update(CLEANER_VERSION).update(s).digest("hex");

// One connection per server process (survives dev hot reloads).
const g = globalThis as unknown as { __usageDb?: DatabaseSync; __usageDbVersion?: string };
export function getDb() {
  if (g.__usageDb && g.__usageDbVersion === CLEANER_VERSION) return g.__usageDb;
  g.__usageDb?.close();
  const source = process.env.USAGE_JSON ?? path.join(process.cwd(), "data", "service-usage.json");
  const local = process.env.USAGE_DB ?? path.join(process.cwd(), "data", "usage.db");
  try {
    g.__usageDb = openDb(local, source);
  } catch (e) {
    // Serverless hosts (e.g. Vercel) mount the app read-only; only the temp dir is writable.
    // The database is rebuilt from the JSON anyway, so a temp copy loses nothing.
    const fallback = path.join(os.tmpdir(), "usage.db");
    console.warn(`Could not open ${local} (${(e as Error).message}); using ${fallback}`);
    g.__usageDb = openDb(fallback, source);
  }
  g.__usageDbVersion = CLEANER_VERSION;
  return g.__usageDb;
}
