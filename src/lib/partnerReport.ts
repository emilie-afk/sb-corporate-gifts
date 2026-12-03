// Partner status report (CSV download). Pure functions, no network.
import {
  PARTNER_CATEGORY_LABEL, CHANNEL_MODEL_LABEL, PRIORITY_LABEL, STAGE_GROUP, STAGE_GROUP_LABEL, STATUS_LABEL, REASON_LABEL, READINESS_LABEL, CONTACT_ROLE_LABEL,
} from "../format";

export const REPORT_COLUMNS = [
  "Partner ID", "Company", "Category", "Channel model", "Priority", "Stage", "Stage detail", "Stage since", "Days in stage",
  "Previous stage", "Stage changed by", "Stage reason", "Owner", "Next action", "Next action due", "Best contact", "Best contact role", "Contact readiness",
] as const;

/** The best contact exactly as the Partners list shows it: the person (or the older contact field), what they are, and a
 *  status line when there is nobody to show. The list and the report both use this, so they never disagree. */
export function bestContactParts(m: any): { contact: string; detail: string; status: string } {
  if (m.best_contact_name) return { contact: m.best_contact_name, detail: [CONTACT_ROLE_LABEL[m.best_contact_role] ?? m.best_contact_role, m.best_contact_verification === "needs_verification" ? "verify" : ""].filter(Boolean).join(" · "), status: "" };
  if (m.readiness === "legacy") return { contact: m.contact_email || m.contact_name || "", detail: "Legacy contact, role unverified", status: "" };
  return { contact: "", detail: "", status: READINESS_LABEL[m.readiness] ?? "Contact needed" };
}

// Spreadsheets trim leading spaces and control characters before deciding whether a cell is a formula, so look past
// them (spaces, tabs, line breaks, other control and invisible characters) for a formula marker, including the
// full-width forms. Any cell that starts with such a character, or with a marker after it, gets a leading ' .
const FORMULA_START = /^[\s\u0000-\u001f\u007f\u00a0\u1680\u180e\u2000-\u200f\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20]/;
const CONTROL_START = /^[\u0000-\u001f\u007f]/;

/** Spreadsheet-safe cell: quoted, and anything a spreadsheet could run as a formula is prefixed with ' . */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (FORMULA_START.test(s) || CONTROL_START.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Calendar date in the business time zone (Pacific), as the rest of the app uses. */
export const businessDate = (d: string | Date | null | undefined) => {
  if (!d) return "";
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? "" : t.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
};
const stageLabel = (status: string | null | undefined) => (status ? STAGE_GROUP_LABEL[STAGE_GROUP[status]] ?? STATUS_LABEL[status] ?? status : "");

export function daysSince(d: string | Date | null | undefined, now = new Date()) {
  if (!d) return "";
  const t = new Date(d).getTime();
  return Number.isNaN(t) ? "" : String(Math.max(0, Math.floor((now.getTime() - t) / 86400000)));
}

export function statusReportRows(rows: any[], now = new Date()): string[][] {
  return rows.map((m) => [
    m.id, m.name,
    PARTNER_CATEGORY_LABEL[m.category] ?? m.category ?? "",
    (m.channel_models ?? []).map((c: string) => CHANNEL_MODEL_LABEL[c] ?? c).join("; "),
    PRIORITY_LABEL[m.priority] ?? m.priority ?? "",
    stageLabel(m.status),
    STATUS_LABEL[m.status] ?? m.status ?? "",
    businessDate(m.stage_since),
    daysSince(m.stage_since, now),
    m.stage_since ? (m.previous_status ? stageLabel(m.previous_status) + (STATUS_LABEL[m.previous_status] && stageLabel(m.previous_status) !== STATUS_LABEL[m.previous_status] ? ` · ${STATUS_LABEL[m.previous_status]}` : "") : "New record") : "",
    m.stage_changed_by ?? "",
    [m.stage_reason ? REASON_LABEL[m.stage_reason] ?? m.stage_reason : "", m.stage_detail ?? ""].filter(Boolean).join(": "),
    m.owner ?? "",
    m.next_action ?? "",
    m.next_due ? String(m.next_due).slice(0, 10) : "",
    ...(() => { const b = bestContactParts(m); return [b.contact, b.detail, READINESS_LABEL[m.readiness] ?? m.readiness ?? ""]; })(),
  ]);
}

/** The whole CSV text (UTF-8 with BOM so Excel shows accents correctly; CRLF line ends). */
export function statusReportCsv(rows: any[], now = new Date()) {
  return "\ufeff" + [REPORT_COLUMNS as readonly string[], ...statusReportRows(rows, now)].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
