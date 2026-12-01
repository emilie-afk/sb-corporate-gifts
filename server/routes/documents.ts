// Team documents (the "How to use" manual). The text lives in the database, never in the public source; only signed-in
// team members can read or change it, and every change is audited with the typed signature.
import { z } from "zod";
import { Router } from "../router";
import { one, tx } from "../db";
import { audit } from "../audit";
import { conflict } from "../http";
import { parse } from "../validate";

const save = z.object({
  body: z.string().max(100000, "The manual is too long (max 100,000 characters)"),
  version: z.number().int().min(0), // 0 = nothing saved yet
});

export function documentRoutes(router: Router) {
  router.get("/manual", async () => {
    const d = await one("select body, version, updated_by, updated_at from team_documents where key = 'manual'");
    return d ?? { body: null, version: 0, updated_by: null, updated_at: null };
  });

  router.post("/manual", async (ctx) => {
    const raw = await ctx.body();
    const a = ctx.actor(raw);
    const d = parse(save, raw);
    return tx(async (c) => {
      const cur = await one("select body, version from team_documents where key = 'manual' for update", [], c);
      if ((cur?.version ?? 0) !== d.version) throw conflict();
      const row = cur
        ? await one(`update team_documents set body = $1, version = version + 1, updated_by = $2, auth_subject = $3, updated_at = now()
                     where key = 'manual' returning body, version, updated_by, updated_at`, [d.body, a.signer, a.sub], c)
        : await one(`insert into team_documents (key, body, updated_by, auth_subject) values ('manual', $1, $2, $3)
                     on conflict (key) do nothing returning body, version, updated_by, updated_at`, [d.body, a.signer, a.sub], c);
      // Two first saves at once: both saw no document, the second insert finds the row the first created.
      if (!row) throw conflict();
      // The audit keeps sizes only; earlier wording is recoverable from database backups, not from the audit log.
      await audit(c, a, { entityType: "team_document", entityId: null, action: cur ? "update" : "create",
        before: cur ? { version: cur.version, length: cur.body.length } : undefined, after: { version: row.version, length: row.body.length } });
      return row;
    });
  });
}
