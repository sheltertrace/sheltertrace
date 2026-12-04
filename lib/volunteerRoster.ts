import { hasRole, type StaffRole } from "./roles";
import { AGENCY_NAME } from "./shelterInfo";
import type { Person } from "./types";

// Volunteer records hold other volunteers' phone numbers and emergency
// contacts. Only these roles may open anything under /volunteers. Exact role
// equality through hasRole(); never a permission or a substring match.
export const VOLUNTEER_MANAGER_ROLES: readonly StaffRole[] = ["Administrator", "Auxiliary Officer / Volunteer Coordinator"];

export function canManageVolunteers(user: { role?: string | null } | null | undefined): boolean {
  return hasRole(user, ...VOLUNTEER_MANAGER_ROLES);
}

// people.role is how the Volunteers page marks a volunteer active or inactive.
export const ACTIVE_VOLUNTEER_ROLE = "Volunteer";
export const INACTIVE_VOLUNTEER_ROLE = "Volunteer (Inactive)";

export type RosterPerson = Pick<Person, "id" | "first_name" | "last_name" | "phone" | "email" | "emergency_contact_name" | "emergency_contact_phone" | "date_added" | "role">;

export interface RosterRow {
  id: string;
  name: string;
  phone: string;
  email: string;
  emergencyName: string;
  emergencyPhone: string;
  added: string;
  active: boolean;
  releaseOnFile: boolean;
}

export type RosterStatusFilter = "active" | "inactive" | "all";
export type RosterSort = "last_name" | "added";

export function toRosterRows(people: RosterPerson[], releaseOnFile: ReadonlySet<string>): RosterRow[] {
  return people.map((p) => ({
    id: p.id,
    name: [p.last_name, p.first_name].filter(Boolean).join(", "),
    phone: p.phone || "",
    email: p.email || "",
    emergencyName: p.emergency_contact_name || "",
    emergencyPhone: p.emergency_contact_phone || "",
    added: p.date_added || "",
    active: p.role === ACTIVE_VOLUNTEER_ROLE,
    releaseOnFile: releaseOnFile.has(p.id),
  }));
}

export function filterRoster(rows: RosterRow[], status: RosterStatusFilter, search: string, sort: RosterSort): RosterRow[] {
  const q = search.trim().toLowerCase();
  const byName = (a: RosterRow, b: RosterRow) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return rows
    .filter((r) => status === "all" || r.active === (status === "active"))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.name.split(", ").reverse().join(" ").toLowerCase().includes(q))
    // Undated volunteers go last; ties fall back to name so the order is stable.
    .sort(sort === "added" ? (a, b) => (a.added || "9999").localeCompare(b.added || "9999") || byName(a, b) : byName);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cssString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function formatRosterDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso;
}

export type RosterPrintKind = "roster" | "signin";

export const ROSTER_PRINT_TITLE = `${AGENCY_NAME} — Volunteer Roster`;

/** A standalone document: no app styles, no theme, nothing but the table. */
export function buildRosterPrintHTML(rows: RosterRow[], kind: RosterPrintKind, printedOn: string, filterLabel: string): string {
  const title = kind === "signin" ? `${AGENCY_NAME} — Volunteer Sign-In Sheet` : ROSTER_PRINT_TITLE;
  const cols: { head: string; cell: (r: RosterRow) => string; cls?: string }[] = kind === "roster"
    ? [
      { head: "Name", cell: (r) => esc(r.name), cls: "name" },
      { head: "Phone", cell: (r) => esc(r.phone), cls: "nowrap" },
      { head: "Email", cell: (r) => esc(r.email), cls: "wrap" },
      { head: "Emergency Contact", cell: (r) => [r.emergencyName, r.emergencyPhone].filter(Boolean).map(esc).join("<br>") },
      { head: "Added", cell: (r) => esc(formatRosterDate(r.added)), cls: "nowrap" },
      { head: "Status", cell: (r) => (r.active ? "Active" : "Inactive") },
      { head: "Release on File", cell: (r) => (r.releaseOnFile ? "Yes" : "No") },
    ]
    : [
      { head: "Name", cell: (r) => esc(r.name), cls: "name" },
      { head: "Status", cell: (r) => (r.active ? "Active" : "Inactive") },
      { head: "Release on File", cell: (r) => (r.releaseOnFile ? "Yes" : "No") },
      { head: "Date", cell: () => "", cls: "blank" },
      { head: "Time In", cell: () => "", cls: "blank" },
      { head: "Time Out", cell: () => "", cls: "blank" },
      { head: "Initials", cell: () => "", cls: "blank" },
    ];
  const body = rows.length === 0
    ? `<tr><td colspan="${cols.length}">No volunteers match this filter.</td></tr>`
    : rows.map((r) => `<tr>${cols.map((c) => `<td${c.cls ? ` class="${c.cls}"` : ""}>${c.cell(r)}</td>`).join("")}</tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="color-scheme" content="only light">
<style>
  @page {
    size: letter landscape;
    margin: 0.5in 0.45in 0.6in;
    @bottom-center { content: "Page " counter(page) " of " counter(pages); font: 9pt Arial, sans-serif; color: #000; }
    @bottom-right { content: ${cssString(`Printed ${printedOn}`)}; font: 9pt Arial, sans-serif; color: #000; }
  }
  :root { color-scheme: only light; }
  html, body { background: #fff !important; color: #000 !important; margin: 0; }
  body { font: 10pt Arial, Helvetica, sans-serif; padding: 0 0.1in; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  table { width: 100%; border-collapse: collapse; table-layout: auto; }
  thead { display: table-header-group; }
  tfoot { display: table-footer-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 1px solid #000; padding: 5px 7px; text-align: left; vertical-align: top; color: #000; background: #fff; }
  th { font-size: 9pt; font-weight: 700; background: #e5e7eb; }
  .title th { border: none; background: #fff; padding: 0 0 8px; font-weight: 400; }
  .title h1 { font-size: 14pt; margin: 0; }
  .title .meta { font-size: 9pt; margin-top: 2px; }
  .nowrap { white-space: nowrap; }
  .wrap { overflow-wrap: anywhere; }
  .name { font-weight: 700; }
  ${kind === "signin" ? "td { height: 0.32in; } .blank { width: 1.1in; } td.name { width: 2.4in; }" : ""}
</style></head><body>
<table>
  <thead>
    <tr class="title"><th colspan="${cols.length}"><h1>${esc(title)}</h1><div class="meta">Printed ${esc(printedOn)} · ${esc(filterLabel)} · ${rows.length} volunteer${rows.length === 1 ? "" : "s"}</div></th></tr>
    <tr>${cols.map((c) => `<th>${c.head}</th>`).join("")}</tr>
  </thead>
  <tbody>${body}</tbody>
</table>
</body></html>`;
}
