import { connection, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { BadRequest, getDashboard, listServices, parseFilters } from "@/lib/queries";

/**
 * GET /api/usage?service=search&from=2026-10-01&to=2026-10-30&q=south
 * All parameters are optional. Returns headline numbers, per-service totals,
 * the daily series, "needs attention" insights and the data-cleaning notes.
 */
export async function GET(request: NextRequest) {
  // node:sqlite is synchronous; wait for a real request so this never runs at build time
  // (and keep it outside the try so Next's prerender signal isn't swallowed).
  await connection();
  try {
    const db = getDb();
    const filters = parseFilters(request.nextUrl.searchParams, listServices(db));
    return Response.json(getDashboard(db, filters));
  } catch (e) {
    if (e instanceof BadRequest) return Response.json({ error: e.message }, { status: 400 });
    console.error("GET /api/usage failed:", e);
    return Response.json({ error: "Could not load usage data" }, { status: 500 });
  }
}
