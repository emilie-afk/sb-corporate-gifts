// FIXTURE TESTS — synthetic orders only. The read-only API for the management dashboard: its own credential,
// read-only behaviour, the same figures as the Revenue page and the reporting API, and no private fields.
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resetDb, call, app, S } from "./helpers";
import { prepareCorporateOrdersPayload, parseCsvObjects } from "../shared/corporateOrders.js";
import { getPool } from "../server/db";

const INGEST = "test-ingest-secret-test-ingest-secret-0001";
const REPORTING = "test-reporting-secret-test-reporting-secret-01";
const TOKEN = "synthetic-readonly-token-aaaaaaaaaaaaaaaaaaaa";
const csv = readFileSync(join(import.meta.dirname, "fixtures", "shopify-orders-SYNTHETIC.csv"), "utf8");
const ro = async (path: string, token: string | null = TOKEN, method = "GET") => {
  const res = await app(new Request(`http://localhost/api/readonly/v1${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() as any };
};
const counts = async () => (await getPool().query(`select (select count(*) from audit_events) a, (select count(*) from rate_limits) r,
  (select count(*) from corporate_task_requests) t, (select max(updated_at) from marketplaces) m`)).rows[0];

beforeAll(async () => {
  await resetDb();
  Object.assign(process.env, { CORPORATE_INGEST_SECRET: INGEST, CORPORATE_REPORTING_SECRET: REPORTING, READONLY_API_ENABLED: "true", READONLY_API_TOKEN: TOKEN });
  const channels = Object.fromEntries((await call("GET", "/channels")).body.channels.map((c: any) => [c.name, c]));
  const { headers, rows } = parseCsvObjects(csv);
  const p = prepareCorporateOrdersPayload(rows, { headers, exportedAt: "2026-10-05T08:00:00.000Z", coverageFrom: "2026-08-10", coverageTo: "2026-10-04", fileName: "synthetic.csv" });
  if (p.refused) throw new Error("refused");
  expect((await app(new Request("http://localhost/api/ingest/shopify-orders", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${INGEST}` }, body: JSON.stringify(p.payload) }))).status).toBe(200);
  expect((await call("POST", "/revenue/adjustments", { ...S, channel_id: channels["Demo Market Bravo"].id, reporting_month: "2026-09", kind: "off_shopify_sale", gift_sales_cents: 50000,
    reason: "PRIVATE-REASON bank transfer", reference: "PRIVATE-REF-1", entry_date: "2026-09-20" })).status).toBe(200);
  for (const [m, ref] of [["2026-08", "AUG-SYN-1"], ["2026-10", "OCT-SYN-1"]])
    expect((await call("POST", "/revenue/adjustments", { ...S, channel_id: channels["Demo Market Bravo"].id, reporting_month: m, kind: "off_shopify_sale", gift_sales_cents: 10000, reason: "Invoice", reference: ref, entry_date: `${m}-15` })).status).toBe(200);
});
afterEach(() => { Object.assign(process.env, { READONLY_API_ENABLED: "true", READONLY_API_TOKEN: TOKEN }); });

describe("credential", () => {
  it("fails closed when off, unset or equal to another secret", async () => {
    process.env.READONLY_API_ENABLED = "";
    expect((await ro("/datasets/pipeline")).status).toBe(503);
    process.env.READONLY_API_ENABLED = "true"; delete process.env.READONLY_API_TOKEN;
    expect((await ro("/datasets/pipeline")).status).toBe(503);
    process.env.READONLY_API_TOKEN = REPORTING;
    expect((await ro("/datasets/pipeline", REPORTING)).body.error.code).toBe("reporting_misconfigured");
  });
  it("rejects the Marketing Dashboard's reporting secret, the ingest secret and sessions", async () => {
    expect((await ro("/datasets/pipeline", REPORTING)).status).toBe(401);
    expect((await ro("/datasets/pipeline", INGEST)).status).toBe(401);
    expect((await ro("/datasets/pipeline", null)).status).toBe(401);
    // and the read-only token reaches nothing else
    const r = await app(new Request("http://localhost/api/reporting/v1/months", { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(r.status).toBe(401);
    const w = await app(new Request("http://localhost/api/reporting/v1/corporate-task-receipts", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "{}" }));
    expect(w.status).toBe(401);
    expect((await ro("/datasets/revenue-months", TOKEN, "POST")).status).toBe(405);
  });
});

describe("datasets", () => {
  it("revenue months equal the reporting API's figures and keep private fields out", async () => {
    const mine = await ro("/datasets/revenue-months?from_month=2026-08&to_month=2026-10");
    const theirs = await (await app(new Request("http://localhost/api/reporting/v1/months?from=2026-08&to=2026-10", { headers: { authorization: `Bearer ${REPORTING}` } }))).json() as any;
    expect(mine.status).toBe(200);
    expect(mine.body.data).toEqual(theirs.months);
    expect(mine.body.currency).toBe("USD"); expect(mine.body.units).toEqual({ amounts: "cents" }); expect(mine.body.timezone).toBe("America/Los_Angeles");
    const t = JSON.stringify(mine.body);
    for (const s of ["PRIVATE-REASON", "PRIVATE-REF-1", "Test Person", "@"]) expect(t).not.toContain(s);
    expect(mine.body.status).toBe("partial");
  });
  it("pages by month with an opaque cursor", async () => {
    const p1 = await ro("/datasets/revenue-months?from_month=2026-08&to_month=2026-10&limit=1");
    expect(p1.body.data).toHaveLength(1); expect(p1.body.pagination.has_more).toBe(true);
    const p2 = await ro(`/datasets/revenue-months?from_month=2026-08&to_month=2026-10&limit=1&cursor=${p1.body.pagination.next_cursor}`);
    expect(p2.body.data[0].id).not.toBe(p1.body.data[0].id);
    expect((await ro("/datasets/revenue-months?from_month=2026-13")).status).toBe(400);
    expect((await ro("/datasets/revenue-months?limit=25")).status).toBe(400);
  });
  it("reads write nothing", async () => {
    const before = await counts();
    for (const p of ["/datasets/revenue-months", "/datasets/pipeline", "/datasets/workflow", ""]) expect((await ro(p)).status).toBe(200);
    expect(await counts()).toEqual(before);
  });
  it("sample signups: unconfigured source is unavailable, not zero", async () => {
    const r = await ro("/datasets/sample-signups");
    expect(r.status).toBe(503); expect(r.body.error.code).toBe("source_unavailable");
  });
});
