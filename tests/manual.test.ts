// Team manual: stored in the database, signed-in only, versioned and audited. Synthetic text only.
import { describe, it, expect, beforeAll } from "vitest";
import { resetDb, call, S } from "./helpers";
import { getPool } from "../server/db";
import { parseMarkdown, parseInline, inlineText } from "../src/lib/markdown";

describe("team manual API", () => {
  beforeAll(resetDb);

  it("is empty until the team adds it", async () => {
    const r = await call("GET", "/manual");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ body: null, version: 0 });
  });

  it("refuses signed-out reads and writes", async () => {
    expect((await call("GET", "/manual", undefined, { cookie: null })).status).toBe(401);
    expect((await call("POST", "/manual", { body: "x", version: 0, ...S }, { cookie: null })).status).toBe(401);
  });

  it("needs a signature and the custom header", async () => {
    expect((await call("POST", "/manual", { body: "x", version: 0 })).status).toBe(400);
    expect((await call("POST", "/manual", { body: "x", version: 0, ...S }, { noCsrf: true })).status).toBe(403);
  });

  it("saves, versions and audits sizes only", async () => {
    const a = await call("POST", "/manual", { body: "# Example manual\n\n- step one", version: 0, ...S });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ version: 1, updated_by: "Test Person" });
    const b = await call("POST", "/manual", { body: "# Example manual\n\n- step two", version: 1, ...S });
    expect(b.body.version).toBe(2);
    expect((await call("GET", "/manual")).body.body).toContain("step two");
    const ev = await getPool().query("select action, before, after from audit_events where entity_type = 'team_document' order by created_at");
    expect(ev.rows.map((r) => r.action)).toEqual(["create", "update"]);
    expect(JSON.stringify(ev.rows)).not.toContain("step");
  });

  it("returns 409 (not a database error) when two first saves race", async () => {
    await getPool().query("delete from team_documents");
    const [a, b] = await Promise.all([
      call("POST", "/manual", { body: "first writer", version: 0, ...S }),
      call("POST", "/manual", { body: "second writer", version: 0, ...S }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const doc = (await call("GET", "/manual")).body;
    expect(doc.version).toBe(1);
    expect(doc.body).toBe((a.status === 200 ? a : b).body.body);
  });

  it("the losing first save gets 409 even when it saw no document", async () => {
    await getPool().query("delete from team_documents");
    // Another first save has inserted but not committed yet: this request sees no row, then its insert waits and loses.
    const other = await getPool().connect();
    try {
      await other.query("begin");
      await other.query("insert into team_documents (key, body, updated_by) values ('manual', 'winner', 'Other Person')");
      const pending = call("POST", "/manual", { body: "loser", version: 0, ...S });
      await new Promise((r) => setTimeout(r, 300));
      await other.query("commit");
      const r = await pending;
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe("conflict");
    } finally { other.release(); }
    expect((await call("GET", "/manual")).body).toMatchObject({ body: "winner", version: 1 });
  });

  it("rejects a stale version and over-long text", async () => {
    expect((await call("POST", "/manual", { body: "late edit", version: 0, ...S })).status).toBe(409);
    expect((await call("POST", "/manual", { body: "x".repeat(100001), version: 1, ...S })).status).toBe(400);
    expect((await call("GET", "/manual")).body.version).toBe(1);
  });
});

describe("manual Markdown subset", () => {
  it("parses headings, lists with one nested level, notes and tables", () => {
    const b = parseMarkdown("# Title\n\nWhere: Partners\n\n1. First\n   - detail\n2. Second\n\n> A note\n\n| When | Do |\n|---|---|\n| a | **b** |\n");
    expect(b.map((x) => x.t)).toEqual(["h", "p", "list", "note", "table"]);
    const list = b[2] as any;
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(2);
    expect(list.items[0].sub.items).toHaveLength(1);
    expect((b[4] as any).rows[0][1][0].t).toBe("strong");
  });

  it("keeps only http(s) links and never produces raw HTML", () => {
    const ok = parseInline("[site](https://example.test/a)");
    expect(ok[0]).toMatchObject({ t: "link", href: "https://example.test/a" });
    const bad = parseInline("[click](javascript:alert(1)) <img src=x onerror=alert(1)>");
    expect(bad.some((n) => n.t === "link")).toBe(false);
    expect(inlineText(bad)).toContain("<img"); // shown as text, React escapes it
  });

  it("treats malformed tables as plain text and always finishes", () => {
    const cases: [string, string[]][] = [
      ["|", ["p"]],
      ["| unfinished table", ["p"]],
      ["| a | b |\n| -- x -- |\n| 1 | 2 |", ["p"]],
      ["Intro\n| unfinished table\n\n- item", ["p", "list"]],
      ["| a | b |\n|---|---|", ["table"]],
      ["| a | b |\n|---|---|\n| 1 | 2 |\n| unfinished", ["table"]],
    ];
    for (const [src, kinds] of cases) expect(parseMarkdown(src).map((b) => b.t), JSON.stringify(src)).toEqual(kinds);
    expect(inlineText((parseMarkdown("| unfinished table")[0] as any).c)).toBe("| unfinished table");
  });

  it("finishes on any mix of Markdown fragments (fuzz)", () => {
    const parts = ["|", "| a |", "|---|", "|-x-|", "#", "# h", "##", ">", "> n", "-", "- i", "  - s", "1.", "1. o", "   2. o", "**", "*", "`", "[x](", "text", "", " "];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 2000; n++) {
      const src = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => parts[Math.floor(rnd() * parts.length)]).join(rnd() < 0.8 ? "\n" : " ");
      expect(() => parseMarkdown(src)).not.toThrow();
    }
  });

  it("gives repeated headings unique ids", () => {
    const ids = parseMarkdown("## Same\n\n## Same").map((x: any) => x.id);
    expect(ids).toEqual(["same", "same-2"]);
  });
});
