import type { MedicalRecord } from "./types";

// The medical section of both printed kennel cards.
//
// A record of something given carries next_due for the NEXT dose. It is still a
// given record: it prints once, with the date given and the next due date. It
// used to print only under "Upcoming" with the due date, hiding that it was given.

const given = (m: MedicalRecord) => m.status === "Administered" || m.status === "Completed";
const unconfirmed = (m: MedicalRecord) => !m.status || !["Administered", "Completed", "Declined", "Skipped"].includes(m.status);

export interface KennelCardMedical { overdue: MedicalRecord[]; current: MedicalRecord[]; unconfirmed: number }

/** Every given record lands in exactly one of overdue / current. */
export function groupKennelCardMedical(records: MedicalRecord[], today: string): KennelCardMedical {
  const done = records.filter(given).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return {
    overdue: done.filter((m) => m.next_due && m.next_due < today),
    current: done.filter((m) => !m.next_due || m.next_due >= today),
    unconfirmed: records.filter(unconfirmed).length,
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const description = (m: MedicalRecord) => (m.description || "").replace(/\s*—\s*Due \(intake auto-scheduled\)\s*$/i, "");
const vet = (m: MedicalRecord) => (!m.vet || /^auto-scheduled$/i.test(m.vet) ? "Not recorded" : m.vet);

export function buildKennelCardMedicalHTML(records: MedicalRecord[], today: string): string {
  const { overdue, current, unconfirmed: pending } = groupKennelCardMedical(records, today);
  const total = overdue.length + current.length;
  const table = (title: string, rows: MedicalRecord[], color: string, head: string, border: string) => rows.length === 0 ? "" : `
    <div style="font-size:10px;font-weight:800;color:${color};text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;">${title} (${rows.length})</div>
    <table style="width:100%;border-collapse:collapse;font-size:10px;margin-bottom:8px;">
      <thead><tr style="background:${head};">${["Type", "Description", "Date Given", "Next Due", "Vet / Staff"].map((h) => `<th style="padding:3px 6px;text-align:left;color:${color};font-weight:700;border:1px solid ${border};">${h}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((m) => `<tr>${[m.type, description(m), m.date, m.next_due, vet(m)].map((v) => `<td style="padding:3px 6px;border:1px solid ${border};font-size:10px;color:#0f172a;">${esc(v || "—")}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>`;
  return `
    <div style="border:1.5px solid #e2e8f0;border-radius:6px;overflow:hidden;">
      <div style="background:#1e3a5f;color:#fff;padding:7px 14px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;display:flex;justify-content:space-between;align-items:center;">
        <span>Medical Summary</span>
        <span style="font-size:10px;font-weight:400;color:#93c5fd;">${total} record${total !== 1 ? "s" : ""} given / completed</span>
      </div>
      <div style="padding:10px 12px;">
        ${total === 0 ? `<div style="color:#64748b;font-style:italic;font-size:11px;padding:6px 0;">No administered records on file</div>` : ""}
        ${table("⚠ Given — Next Dose Overdue", overdue, "#991b1b", "#fee2e2", "#fca5a5")}
        ${table("Given / Completed", current, "#15803d", "#dcfce7", "#86efac")}
        ${pending > 0 ? `<div style="font-size:10px;font-weight:700;color:#b45309;">${pending} scheduled record${pending !== 1 ? "s" : ""} not confirmed as given and not listed.</div>` : ""}
      </div>
    </div>`;
}
