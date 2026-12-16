// Read-only API for the management dashboard's server (contract v1; core in server/readonly-api.mjs).
//
//   GET /api/readonly/v1[/datasets/:name]   Authorization: Bearer <READONLY_API_TOKEN>
//
// Separate from /api/reporting/v1 (the Marketing Dashboard connection, which also carries two POST routes and a
// database-backed rate limit). This path reuses the same report builders (monthsReport, pipelineReport,
// workflowReport, sampleSignupsReport), so its figures are exactly the Revenue page's and the reporting API's, and it
// writes nothing. Never returned: orders, customers, contacts, notes, terms, match rules, Slack content or secrets.
import { HttpError } from "./http";
import { withReadonlyScope, ReadonlyAbandoned } from "./db";
import { monthsReport, pipelineReport, workflowReport, REPORTING_TIMEZONE } from "./reportingEndpoint";
import { sampleSignupsReport } from "./lib/sampleSignups";
import { ApiError, createReadonlyApi, invalid, unavailable, encodeCursor, type Ctx } from "./readonly-api.mjs";

export const READONLY_APP = { id: "sb-corporate-gifts", name: "Corporate Gifting", url: "https://sb-corporate-gifts.netlify.app/",
  notes: ["Amounts are in cents (USD).", "Corporate revenue is the Corporate Gifting app's own figure; it can overlap Shopify channel totals and must never be added to them."] };
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const iso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);

/** Maps the app's own errors: bad input stays 400, a source it cannot reach is 503, the rest propagate (500). */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e: any) {
    if ((e as any)?.code === "57014" || e instanceof ReadonlyAbandoned) throw e; // timeouts: reported as 504 by inReadonlyScope
    if (e instanceof HttpError) {
      if (e.status === 400) throw invalid(e.message);
      if (e.status === 502 || e.status === 503) throw unavailable();
    }
    if (/DATABASE_URL|ECONNREFUSED|Connection terminated|timeout/i.test(String(e?.message))) throw unavailable("The database could not be read.");
    throw e;
  }
}

/**
 * Every dataset read runs inside withReadonlyScope (server/db.ts): one connection, a READ ONLY transaction and a
 * statement timeout, so the database refuses writes and stops slow statements even after the API stops waiting.
 */
function inReadonlyScope(datasets: Record<string, any>): Record<string, any> {
  const run = async (fn: () => Promise<any>, signal?: AbortSignal) => {
    try { return await withReadonlyScope(fn, signal); } catch (e: any) {
      if (e instanceof ReadonlyAbandoned || e?.code === "57014") throw new ApiError(504, "source_timeout", "The source did not answer in time.");
      throw e;
    }
  };
  for (const d of Object.values(datasets)) {
    const list = d.list, detail = d.detail;
    d.list = (ctx: Ctx) => run(() => list(ctx), ctx.signal);
    if (detail) d.detail = (ctx: Ctx, id: string) => run(() => detail(ctx, id), ctx.signal);
  }
  return datasets;
}

export const readonlyHandler = createReadonlyApi({
  app: READONLY_APP,
  otherSecrets: ["CORPORATE_REPORTING_SECRET", "CORPORATE_INGEST_SECRET", "CORPORATE_SLACK_INGEST_SECRET", "SESSION_SECRET", "GOOGLE_CLIENT_SECRET", "SHEET_READER_KEY"],
  maxConcurrent: 1, // one read-only database read per instance: the pool is small and the app comes first
  datasets: inReadonlyScope({
    "revenue-months": {
      description: "Corporate gifting revenue per month (all corporate channels) with a per-channel breakdown and completeness. Same figures as the Revenue page.",
      pollMinutes: 360, cacheMs: 60_000, timezone: REPORTING_TIMEZONE, currency: "USD", units: { amounts: "cents" },
      query: { params: { from_month: { re: MONTH }, to_month: { re: MONTH } }, page: { default: 12, max: 24 } },
      list: async ({ query }: Ctx) => {
        const p = new URLSearchParams();
        if (query.filters.from_month) p.set("from", query.filters.from_month);
        if (query.filters.to_month) p.set("to", query.filters.to_month);
        if (query.cursor) { if (typeof query.cursor.m !== "string" || !MONTH.test(query.cursor.m)) throw invalid("Invalid cursor."); p.set("cursor", query.cursor.m); }
        p.set("limit", String(query.limit));
        const r: any = await guarded(() => monthsReport(p));
        const reasons = [...new Set<string>(r.months.flatMap((m: any) => m.completeness_reasons))];
        const next = r.next_cursor ? encodeCursor({ m: r.next_cursor }) : null;
        return {
          data: r.months, data_updated_at: iso(r.as_of),
          status: !r.months.length ? "empty" : r.months.some((m: any) => m.completeness !== "complete") ? "partial" : "ok", status_reasons: reasons,
          pagination: { limit: query.limit!, next_cursor: next, has_more: !!next },
          period: { from: query.filters.from_month ?? null, to: query.filters.to_month ?? null, granularity: "month" },
        };
      },
    },
    pipeline: {
      description: "Corporate partner pipeline: marketplace counts by provider type and status, as of now.",
      pollMinutes: 360, cacheMs: 60_000, query: {},
      list: async () => {
        const r: any = await guarded(() => pipelineReport());
        return { data: r.counts.map((c: any) => ({ provider_type: c.provider_type, status: c.status, count: c.n })), data_updated_at: iso(r.as_of) };
      },
    },
    workflow: {
      description: "Sample box progress, open and overdue follow-ups, and recent decisions/blockers (one-line titles).",
      pollMinutes: 60, cacheMs: 60_000, timezone: REPORTING_TIMEZONE, query: {},
      list: async () => {
        const r: any = await guarded(() => workflowReport());
        return { data: { business_date: r.today, sample_progress: r.sample_progress, follow_ups: r.follow_ups, recent: r.recent }, data_updated_at: iso(r.as_of) };
      },
    },
    "sample-signups": {
      description: "All-time count of corporate sample box signups (count only).",
      pollMinutes: 1440, cacheMs: 5 * 60_000, query: {},
      list: async () => {
        const r: any = await guarded(() => sampleSignupsReport());
        // checked_at is when the app last read the signup sheet, not when a signup happened.
        return { data: { count: r.count, checked_at: r.checked_at } };
      },
    },
  }),
});

export async function handleReadonly(req: Request): Promise<Response> {
  return readonlyHandler(req, process.env);
}
