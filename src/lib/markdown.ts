// A small, safe Markdown subset for team-written text (the "How to use" manual). It produces a plain tree that the
// UI renders with React elements — never HTML strings — so stored text can't inject markup or scripts.
// Supported: # / ## / ### headings, paragraphs, "- " and "1. " lists (one nested level, indented 2+ spaces),
// "> " notes, tables (| a | b |), **bold**, *italic*, `code` and [links](https://…) (http/https only).

export type Inline =
  | { t: "text"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] };

export type ListItem = { c: Inline[]; sub?: Block };
export type Block =
  | { t: "h"; level: 1 | 2 | 3; c: Inline[]; id: string }
  | { t: "p"; c: Inline[] }
  | { t: "note"; c: Inline[] }
  | { t: "list"; ordered: boolean; items: ListItem[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] };

const LIST = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** A table starts at line i only when a pipe row is followed by a valid separator row; anything else is plain text. */
const tableAt = (lines: string[], i: number) => lines[i].trim().startsWith("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]);
const isListStart = (line: string) => { const m = line.match(LIST); return !!m && m[1].length < 2; };

export function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "section";
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => { if (buf) { out.push({ t: "text", v: buf }); buf = ""; } };
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^\*\*(.+?)\*\*/))) { flush(); out.push({ t: "strong", c: parseInline(m[1]) }); i += m[0].length; continue; }
    if ((m = rest.match(/^\*([^*\s](?:[^*]*?[^*\s])?)\*/))) { flush(); out.push({ t: "em", c: parseInline(m[1]) }); i += m[0].length; continue; }
    if ((m = rest.match(/^`([^`]+)`/))) { flush(); out.push({ t: "code", v: m[1] }); i += m[0].length; continue; }
    if ((m = rest.match(/^\[([^\]]+)\]\(([^)\s]+)\)/))) {
      flush();
      const href = m[2];
      if (/^https?:\/\//i.test(href)) out.push({ t: "link", href, c: parseInline(m[1]) });
      else out.push({ t: "text", v: m[1] }); // other schemes (javascript:, data:…) are dropped, the label is kept
      i += m[0].length; continue;
    }
    buf += s[i]; i++;
  }
  flush();
  return out;
}

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => parseInline(c.trim()));

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  let i = 0;
  let last = -1;
  while (i < lines.length) {
    // Every pass must consume at least one line; fail loudly instead of looping forever if a rule ever stops doing so.
    if (i <= last) throw new Error(`Markdown parser did not advance at line ${i + 1}`);
    last = i;
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const base = slug(h[2]); const n = ids.get(base) ?? 0; ids.set(base, n + 1);
      blocks.push({ t: "h", level: h[1].length as 1 | 2 | 3, c: parseInline(h[2].trim()), id: n ? `${base}-${n + 1}` : base });
      i++; continue;
    }
    if (tableAt(lines, i)) {
      const head = cells(line); const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) { rows.push(cells(lines[i])); i++; }
      blocks.push({ t: "table", head, rows });
      continue;
    }
    if (line.startsWith(">")) {
      const parts: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) { parts.push(lines[i].replace(/^>\s?/, "")); i++; }
      blocks.push({ t: "note", c: parseInline(parts.join(" ").trim()) });
      continue;
    }
    const lm = line.match(LIST);
    if (lm && isListStart(line)) {
      const ordered = /\d/.test(lm[2]);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST);
        if (!m) {
          // A wrapped continuation line belongs to the previous item.
          if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) { appendText(items[items.length - 1], lines[i].trim()); i++; continue; }
          break;
        }
        if (m[1].length >= 2 && items.length) {
          const subOrdered = /\d/.test(m[2]);
          const last = items[items.length - 1];
          if (!last.sub || last.sub.t !== "list") last.sub = { t: "list", ordered: subOrdered, items: [] };
          last.sub.items.push({ c: parseInline(m[3]) });
        } else {
          if (/\d/.test(m[2]) !== ordered) break;
          items.push({ c: parseInline(m[3]) });
        }
        i++;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }
    // Paragraph. The first line is always consumed, so every pass of the outer loop advances (a stray "|" line, a
    // malformed table or any unrecognised line becomes plain text instead of stalling the parser).
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#{1,3})\s/.test(lines[i]) && !lines[i].startsWith(">") && !tableAt(lines, i) && !isListStart(lines[i])) {
      para.push(lines[i].trim()); i++;
    }
    blocks.push({ t: "p", c: parseInline(para.join(" ")) });
  }
  return blocks;
}

function appendText(item: ListItem, text: string) {
  if (item.sub && item.sub.t === "list" && item.sub.items.length) item.sub.items[item.sub.items.length - 1].c.push({ t: "text", v: " " }, ...parseInline(text));
  else item.c.push({ t: "text", v: " " }, ...parseInline(text));
}

/** Plain text of inline nodes (for headings in the contents list). */
export function inlineText(c: Inline[]): string {
  return c.map((n) => (n.t === "text" || n.t === "code" ? n.v : inlineText(n.c))).join("");
}
