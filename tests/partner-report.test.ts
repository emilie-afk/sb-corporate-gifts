// Partner status report (stage dates) and owners from a file. Synthetic partners and names only.
import { describe, it, expect, beforeAll } from "vitest";
import { resetDb, call, S } from "./helpers";
import { getPool } from "../server/db";
import { statusReportCsv, REPORT_COLUMNS, csvCell, bestContactParts } from "../src/lib/partnerReport";
import { parseCsv } from "../server/lib/partnerImport";

const mk = async (name: string) => (await call("POST", "/marketplaces", { ...S, name, provider_type: "marketplace" })).body.marketplace.id as string;
const ownersOf = async (ids: string[]) => { const by = new Map((await listAll()).map((m) => [m.id, m.owner])); return ids.map((id) => by.get(id) ?? null); };
const listAll = async () => (await call("GET", "/marketplaces?view=all")).body.marketplaces as any[];

describe("stage dates in the partner list", () => {
  let a = "", b = "";
  beforeAll(async () => { await resetDb(); a = await mk("Example Partner One"); b = await mk("Example Partner Two"); });

  it("shows when each partner entered its current stage, and from where", async () => {
    await getPool().query("update status_history set created_at = '2026-10-01T18:00:00Z' where marketplace_id = $1", [a]);
    const ok = await call("POST", "/marketplaces/bulk-stage", { ...S, ids: [a], confirm_ids: [a], to_status: "contacted" });
    expect(ok.status).toBe(200);
    const rows = await listAll();
    const one = rows.find((r) => r.id === a), two = rows.find((r) => r.id === b);
    expect(one).toMatchObject({ status: "contacted", previous_status: "prospect", stage_changed_by: "Test Person" });
    expect(new Date(one.stage_since).getTime()).toBeGreaterThan(Date.parse("2026-11-01"));
    expect(two.status).toBe("prospect");
    expect(two.previous_status ?? null).toBeNull(); // created at this stage
  });

  it("builds a CSV with the stage, its date and the owner column", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const csv = statusReportCsv([
      { id: "11111111-1111-4111-8111-111111111111", name: "=Example Formula Co", category: "events_promo", channel_models: ["wholesale"], priority: "a",
        status: "contacted", stage_since: "2026-11-30T20:00:00Z", previous_status: "prospect", stage_changed_by: "Test Person", owner: "Example Owner", readiness: "route" },
      { id: "22222222-2222-4222-8222-222222222222", name: "Example Two", category: "uncategorized", channel_models: [], priority: "not_assessed",
        status: "on_hold", stage_since: null, owner: null, stage_reason: "no_current_demand", stage_detail: "Revisit in spring" },
    ], now);
    expect(csv.startsWith("\ufeff")).toBe(true);
    const g = parseCsv(csv);
    expect(g[0]).toEqual([...REPORT_COLUMNS]);
    const col = (k: string) => g[0].indexOf(k);
    expect(g[1][col("Company")]).toBe("'=Example Formula Co"); // never runs as a formula
    expect(g[1][col("Stage")]).toBe("Contacted");
    expect(g[1][col("Stage since")]).toBe("2026-11-30");
    expect(g[1][col("Days in stage")]).toBe("2");
    expect(g[1][col("Previous stage")]).toBe("Prospect");
    expect(g[1][col("Owner")]).toBe("Example Owner");
    expect(g[2][col("Stage since")]).toBe("");
    expect(g[2][col("Stage reason")]).toBe("No current demand: Revisit in spring");
    expect([g[1][col("Best contact")], g[1][col("Best contact role")], g[1][col("Contact readiness")]]).toEqual(["", "", "Published route only"]);
  });

  it("exports the contact the list shows, with readiness in its own column", () => {
    const rows = [
      { id: "1", name: "A", status: "prospect", readiness: "contact", best_contact_name: "Example Person", best_contact_role: "supplier_sourcing", best_contact_verification: "needs_verification" },
      { id: "2", name: "B", status: "prospect", readiness: "legacy", contact_email: "buyer@example.test", contact_name: "Example Buyer" },
      { id: "3", name: "C", status: "prospect", readiness: "legacy", contact_name: "Example Name Only" },
      { id: "4", name: "D", status: "prospect", readiness: "needed" },
    ];
    const g = parseCsv(statusReportCsv(rows));
    const c = (k: string) => g[0].indexOf(k);
    const pick = (i: number) => [g[i][c("Best contact")], g[i][c("Best contact role")], g[i][c("Contact readiness")]];
    expect(pick(1)).toEqual(["Example Person", "Supplier sourcing / buyer · verify", "Has a contact"]);
    expect(pick(2)).toEqual(["buyer@example.test", "Legacy contact, role unverified", "Legacy contact, role unverified"]);
    expect(pick(3)).toEqual(["Example Name Only", "Legacy contact, role unverified", "Legacy contact, role unverified"]);
    expect(pick(4)).toEqual(["", "", "Contact needed"]);
    expect(bestContactParts(rows[0]).contact).toBe("Example Person"); // the list renders from the same function
  });

  it("guards formula markers behind whitespace, line breaks and control or invisible characters", () => {
    const risky = ["=1+1", "+1", "-1", "@SUM(A1)", " =1+1", "  @x", "\t=x", "\n=cmd", "\r\n+1", "\u0000-2", "\u00a0=1", "\u200b=1", "\u3000=1",
      "\ufeff@x", "\uff1d1+1", "\uff0b1", " \uff20x", "\tplain tab", "\nline first"];
    for (const v of risky) expect(csvCell(v), JSON.stringify(v)).toBe(`"'${v.replace(/"/g, '""')}"`);
    for (const v of ["Example", "a = b", "Price - Net", "x@example.test", "", "1+1", "Line one\n=not first"]) expect(csvCell(v), JSON.stringify(v)).toBe(`"${v}"`);
    expect(csvCell('He said "=hi"')).toBe('"He said ""=hi"""');
  });
});

describe("assigning an owner to several partners", () => {
  let ids: string[] = [];
  beforeAll(async () => {
    await resetDb();
    ids = [await mk("Example Alpha"), await mk("Example Beta"), await mk("Example Gamma")];
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [ids[2]], set: { owner: "Example Owner" } });
  });

  it("previews, then saves one owner for the ticked partners, reusing the existing spelling", async () => {
    const body = { ...S, ids: ids.slice(0, 2), set: { owner: "  example   owner " } };
    const pv = await call("POST", "/marketplaces/bulk-update", { ...body, dry_run: true });
    expect(pv.body.changed).toBe(2);
    expect(pv.body.rows[0].diff[0]).toMatchObject({ field: "owner", before: null, after: "Example Owner" });
    expect((await listAll()).filter((r) => r.owner).length).toBe(1); // preview saved nothing
    expect((await call("POST", "/marketplaces/bulk-update", body)).body.changed).toBe(2);
    expect(await ownersOf(ids)).toEqual(["Example Owner", "Example Owner", "Example Owner"]);
    const owners = (await call("GET", "/marketplaces?view=all")).body.owners;
    expect(owners).toEqual(["Example Owner"]);
  });

  it("keeps the spelling even when it is only on the selected partners", async () => {
    const solo = await mk("Example Solo"), other = await mk("Example Other");
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [solo], set: { owner: "Unique Spelling" } });
    const r = await call("POST", "/marketplaces/bulk-update", { ...S, ids: [solo, other], set: { owner: "unique  SPELLING" } });
    expect(r.status).toBe(200);
    expect(await ownersOf([solo, other])).toEqual(["Unique Spelling", "Unique Spelling"]);
  });

  it("picks one spelling deterministically when several are already in use", async () => {
    const [p1, p2, p3, p4] = [await mk("Example P1"), await mk("Example P2"), await mk("Example P3"), await mk("Example P4")];
    // Tie (one each): fixed binary order puts the capitalised spelling first.
    await getPool().query("update marketplaces set owner = case id when $1 then 'Sam Lee' when $2 then 'sam lee' end where id in ($1, $2)", [p1, p2]);
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [p3], set: { owner: "SAM LEE" } });
    expect(await ownersOf([p3])).toEqual(["Sam Lee"]);
    // Now "Sam Lee" is used twice: still the winner, also for a partner that had the other spelling.
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [p2, p4], set: { owner: "sam lee" } });
    expect(await ownersOf([p1, p2, p3, p4])).toEqual(["Sam Lee", "Sam Lee", "Sam Lee", "Sam Lee"]);
    // The most-used spelling wins over binary order.
    await getPool().query("update marketplaces set owner = 'kim ra' where id in ($1, $2)", [p1, p2]);
    await getPool().query("update marketplaces set owner = 'Kim Ra' where id = $1", [p3]);
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [p4], set: { owner: "KIM RA" } });
    expect(await ownersOf([p4])).toEqual(["kim ra"]);
  });

  it("blank clears the owner; a new name is kept as typed", async () => {
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [ids[0]], set: { owner: "" } });
    await call("POST", "/marketplaces/bulk-update", { ...S, ids: [ids[1]], set: { owner: "New Person" } });
    expect(await ownersOf(ids)).toEqual([null, "New Person", "Example Owner"]);
  });
});
