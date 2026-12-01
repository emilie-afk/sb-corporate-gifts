// "How to use this site": the team's manual. The text is written by the team and stored in the app's private database
// (not in this public source), shown only to signed-in team members, and edited here with a typed signature.
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { get, post } from "../api";
import { Overlay, ErrorBox, Loading, SignerField, FormActions, useLoad, useSave, useSigner, rememberSigner } from "../components/ui";
import { parseMarkdown, inlineText, type Block, type Inline } from "../lib/markdown";
import { dateTime } from "../format";

type Doc = { body: string | null; version: number; updated_by: string | null; updated_at: string | null };

export function Manual({ onClose }: { onClose: () => void }) {
  const doc = useLoad<Doc>(() => get("/manual"), []);
  const [editing, setEditing] = useState(false);
  const d = doc.data;
  return (
    <Overlay title="How to use this site" subtitle="The team's manual" onClose={onClose}>
      {doc.loading && !d && <Loading />}
      <ErrorBox error={doc.error} />
      {d && (editing
        ? <ManualEditor doc={d} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); doc.reload(); }} />
        : (
          <>
            <div className="toolbar secondary">
              {d.updated_at && <span className="hint">Last updated {dateTime(d.updated_at)} by {d.updated_by}</span>}
              <div className="spacer" />
              <button className="btn small" onClick={() => setEditing(true)}>Edit manual</button>
            </div>
            {d.body?.trim()
              ? <ManualView body={d.body} />
              : <p className="hint">The manual hasn't been added yet. Choose <em>Edit manual</em> and paste the team's manual (Markdown).</p>}
          </>
        ))}
    </Overlay>
  );
}

function ManualView({ body }: { body: string }) {
  const blocks = useMemo(() => parseMarkdown(body), [body]);
  const toc = blocks.filter((b): b is Extract<Block, { t: "h" }> => b.t === "h" && b.level <= 2);
  const jump = (id: string) => document.getElementById(`manual-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <div className="manual">
      {toc.length > 2 && (
        <nav className="manual-toc" aria-label="Manual contents">
          {toc.map((h) => <button key={h.id} className="btn ghost small" onClick={() => jump(h.id)}>{inlineText(h.c)}</button>)}
        </nav>
      )}
      {blocks.map((b, i) => <BlockView key={i} b={b} />)}
    </div>
  );
}

function BlockView({ b }: { b: Block }) {
  switch (b.t) {
    case "h": {
      const Tag = (b.level === 1 ? "h2" : b.level === 2 ? "h3" : "h4") as "h2" | "h3" | "h4";
      return <Tag id={`manual-${b.id}`} className="manual-heading">{inl(b.c)}</Tag>;
    }
    case "p": {
      const t = inlineText(b.c);
      return <p className={/^Where:/.test(t) ? "manual-where" : undefined}>{inl(b.c)}</p>;
    }
    case "note": return <p className="hint">{inl(b.c)}</p>;
    case "list": {
      const L = b.ordered ? "ol" : "ul";
      return <L>{b.items.map((it, i) => <li key={i}>{inl(it.c)}{it.sub && <BlockView b={it.sub} />}</li>)}</L>;
    }
    case "table":
      return (
        <table className="table compact">
          <thead><tr>{b.head.map((c, i) => <th key={i}>{inl(c)}</th>)}</tr></thead>
          <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{inl(c)}</td>)}</tr>)}</tbody>
        </table>
      );
  }
}

function inl(c: Inline[]): ReactNode {
  return c.map((n, i) => {
    switch (n.t) {
      case "text": return n.v;
      case "strong": return <strong key={i}>{inl(n.c)}</strong>;
      case "em": return <em key={i}>{inl(n.c)}</em>;
      case "code": return <code key={i}>{n.v}</code>;
      case "link": return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{inl(n.c)}</a>;
    }
  });
}

function ManualEditor({ doc, onCancel, onSaved }: { doc: Doc; onCancel: () => void; onSaved: () => void }) {
  const [body, setBody] = useState(doc.body ?? "");
  const [signer, setSigner] = useSigner();
  const s = useSave();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await s.run(() => post("/manual", { body, version: doc.version, signer_name: signer }));
    if (ok) { rememberSigner(signer); onSaved(); }
  };
  return (
    <form onSubmit={submit} className="manual-form">
      <p className="hint">Markdown: <code># Title</code>, <code>## Section</code>, <code>- item</code>, <code>1. step</code>, <code>**bold**</code>, <code>*italic*</code>, <code>&gt; note</code>, tables with <code>|</code>. A paragraph starting with “Where:” is shown as the section's location.</p>
      <label className="field wide">
        <span className="label">Manual text</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={24} spellCheck className="manual-source" />
      </label>
      <p className="hint">{body.length.toLocaleString()} / 100,000 characters</p>
      <details>
        <summary>Preview</summary>
        <div className="manual-preview"><ManualView body={body} /></div>
      </details>
      <SignerField value={signer} onChange={setSigner} error={s.fe("signer_name")} />
      <ErrorBox error={s.error} />
      <FormActions saving={s.saving} onCancel={onCancel} label="Save manual" />
    </form>
  );
}
