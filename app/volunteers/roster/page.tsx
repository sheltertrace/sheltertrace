"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AppShell from "@/components/layout/AppShell";
import { fetchVolunteerRoster } from "@/lib/data";
import { errorMessage } from "@/lib/utils";
import {
  buildRosterPrintHTML, filterRoster, formatRosterDate, toRosterRows,
  type RosterPrintKind, type RosterRow, type RosterSort, type RosterStatusFilter,
} from "@/lib/volunteerRoster";

// Access is enforced by app/volunteers/layout.tsx before this page renders.

const STATUS_LABEL: Record<RosterStatusFilter, string> = { active: "Active volunteers", inactive: "Inactive volunteers", all: "All volunteers" };

export default function VolunteerRosterPage() {
  const [rows, setRows] = useState<RosterRow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<RosterStatusFilter>("active");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<RosterSort>("last_name");
  const [printError, setPrintError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const { people, releaseOnFile } = await fetchVolunteerRoster();
      setRows(toRosterRows(people, releaseOnFile));
    } catch (e) {
      setRows(null);
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => (rows ? filterRoster(rows, status, search, sort) : []), [rows, status, search, sort]);

  const print = (kind: RosterPrintKind) => {
    setPrintError("");
    if (!rows) return;
    const w = window.open("", "_blank", "width=1100,height=850");
    if (!w) { setPrintError("The print window was blocked by the browser. Allow pop-ups for this site and try again."); return; }
    const printedOn = new Date().toLocaleString("en-US", { month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" });
    const label = [STATUS_LABEL[status], search.trim() && `name contains "${search.trim()}"`].filter(Boolean).join(" · ");
    w.document.open();
    w.document.write(buildRosterPrintHTML(shown, kind, printedOn, label));
    w.document.close();
    w.focus();
    // Give the new document a moment to lay out before the dialog opens.
    setTimeout(() => w.print(), 250);
  };

  const canPrint = !loading && !!rows;

  return (
    <AppShell title="Volunteer Roster">
      <div style={{ marginBottom: 12 }}>
        <Link href="/volunteers" style={{ color: "var(--teal)", textDecoration: "none", fontSize: 13, fontWeight: 600 }}>← Back to Volunteers</Link>
      </div>

      {loadError && (
        <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "1px solid var(--d-danger-edge, #dc2626)", color: "var(--d-danger-fg, #991b1b)", borderRadius: 8, padding: "10px 14px", marginBottom: 12, fontWeight: 600, fontSize: 13, display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <span>The volunteer roster could not be loaded: {loadError}. This is not an empty roster, and nothing can be printed until it loads.</span>
          <button className="btn btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      )}
      {printError && (
        <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "1px solid var(--d-danger-edge, #dc2626)", color: "var(--d-danger-fg, #991b1b)", borderRadius: 8, padding: "10px 14px", marginBottom: 12, fontWeight: 600, fontSize: 13 }}>
          {printError}
        </div>
      )}

      <div className="card" style={{ padding: 12, marginBottom: 12, display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>
          Status
          <select className="form-input" value={status} onChange={(e) => setStatus(e.target.value as RosterStatusFilter)}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="all">All</option>
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600, flex: "1 1 200px" }}>
          Search by name
          <input className="form-input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="First or last name" />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 600 }}>
          Sort by
          <select className="form-input" value={sort} onChange={(e) => setSort(e.target.value as RosterSort)}>
            <option value="last_name">Last name</option>
            <option value="added">Date added</option>
          </select>
        </label>
        <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
          <button className="btn btn-primary btn-sm" disabled={!canPrint} onClick={() => print("roster")}>🖨 Print Roster</button>
          <button className="btn btn-secondary btn-sm" disabled={!canPrint} onClick={() => print("signin")}>🖨 Print Sign-In Sheet</button>
        </div>
      </div>

      <div style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 8 }}>
        {rows ? `${shown.length} of ${rows.length} volunteer${rows.length === 1 ? "" : "s"} shown` : loading ? "Loading…" : ""}
        {" · "}&ldquo;Added&rdquo; is the date the person was added to ShelterTrace. &ldquo;Release on file&rdquo; means a Volunteer Agreement &amp; Release form is linked to them in ShelterTrace; paper forms are not counted.
      </div>

      <div className="card" style={{ padding: 0, overflowX: "auto" }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th><th>Phone</th><th>Email</th><th>Emergency Contact</th><th>Added</th><th>Status</th><th>Release on File</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="empty-state">Loading…</td></tr>
            ) : !rows ? (
              <tr><td colSpan={7} className="empty-state">The roster could not be loaded</td></tr>
            ) : shown.length === 0 ? (
              <tr><td colSpan={7} className="empty-state">No volunteers match these filters</td></tr>
            ) : shown.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/volunteers/${r.id}`} style={{ fontWeight: 700, color: "var(--teal)", textDecoration: "none" }}>{r.name}</Link></td>
                <td style={{ fontSize: 12, whiteSpace: "nowrap" }}>{r.phone || "—"}</td>
                <td style={{ fontSize: 12 }}>{r.email || "—"}</td>
                <td style={{ fontSize: 12 }}>{r.emergencyName || r.emergencyPhone ? <>{r.emergencyName}{r.emergencyName && r.emergencyPhone ? <br /> : null}{r.emergencyPhone}</> : "—"}</td>
                <td style={{ fontSize: 12, whiteSpace: "nowrap" }}>{r.added ? formatRosterDate(r.added) : "—"}</td>
                <td style={{ fontSize: 12 }}>{r.active ? "Active" : "Inactive"}</td>
                <td style={{ fontSize: 12 }}>{r.releaseOnFile ? "Yes" : "No"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
