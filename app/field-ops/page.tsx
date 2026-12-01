"use client";
import { bg as bgColor, edge as edgeColor, fg as fgColor } from "@/lib/tone";

import { hasRole } from "@/lib/roles";
import { useState, useEffect, useCallback } from "react";
import AppShell from "@/components/layout/AppShell";
import dynamic from "next/dynamic";
import {
  fetchOfficerFieldStatuses,
  fetchTodayActivity,
  fetchFieldActivity,
} from "@/lib/fieldOps";
import type { OfficerFieldProfile, FieldActivity, FieldStatus } from "@/lib/types";

const OfficerMap = dynamic(() => import("@/components/map/OfficerMap"), { ssr: false });

// ── Constants ─────────────────────────────────────────────────────────────────

const STATUS_COLORS: Record<FieldStatus, { bg: string; text: string; dot: string }> = {
  "On Duty":  { bg: "#e6f4ea", text: "#1e7e34", dot: "#28a745" },
  "En Route": { bg: "#fff3cd", text: "#856404", dot: "#ffc107" },
  "On Scene": { bg: "#cce5ff", text: "#004085", dot: "#0d6efd" },
  "Available":{ bg: "#d1ecf1", text: "#0c5460", dot: "#17a2b8" },
  "Break":    { bg: "#f8d7da", text: "#721c24", dot: "#dc3545" },
  "Off Duty": { bg: "#f0f0f0", text: "#6c757d", dot: "#adb5bd" },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function elapsed(ts?: string | null): string {
  if (!ts) return "—";
  const mins = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m ago` : `${hrs}h ago`;
}

// ── Officer card ──────────────────────────────────────────────────────────────

function OfficerCard({ officer }: { officer: OfficerFieldProfile }) {
  const status  = (officer.current_field_status as FieldStatus) || "Off Duty";
  const colors  = STATUS_COLORS[status] ?? STATUS_COLORS["Off Duty"];
  const onDuty  = status !== "Off Duty";
  const hasGPS  = officer.last_location_lat != null && officer.last_location_lng != null;

  return (
    <div style={{ background: "var(--d-surface, #fff)", border: "1px solid var(--d-border, #e0e0e0)", borderRadius: 10, padding: "14px 18px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
        <div style={{ fontWeight: 700, fontSize: 15 }}>
          {officer.first_name} {officer.last_name}
        </div>
        <span className="pill" style={{ background: bgColor(colors.bg), color: fgColor(colors.text), borderRadius: 20, padding: "3px 12px", fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", gap: 5 }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: bgColor(colors.dot), display: "inline-block" }} />
          {status}
        </span>
      </div>

      <div style={{ fontSize: 12, color: "var(--d-text-secondary, #555)", marginBottom: 4 }}>
        {officer.badge ? `Badge ${officer.badge}` : `@${officer.username}`}
        {!hasRole(officer, "Officer") ? ` · ${officer.role}` : ""}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: "var(--d-text-muted, #888)" }}>
        <span>Updated: {elapsed(officer.last_status_update)}</span>
        {onDuty && (
          hasGPS ? (
            <span style={{ color: "var(--d-success-fg, #16a34a)", fontWeight: 600 }}>
              ● GPS active
            </span>
          ) : (
            <span style={{ color: "var(--d-text-muted, #94a3b8)" }}>No GPS</span>
          )
        )}
        {officer.tracking_active && (
          <span className="pill" style={{ color: "var(--d-success-fg, #16a34a)", fontSize: 11, fontWeight: 700, background: "var(--d-success-bg, #dcfce7)", padding: "1px 6px", borderRadius: 8 }}>📍 Tracking</span>
        )}
      </div>

      {officer.phone && (
        <a href={`tel:${officer.phone}`} style={{ fontSize: 12, color: "var(--teal)", textDecoration: "none", marginTop: 4, display: "block" }}>
          📱 {officer.phone}
        </a>
      )}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

type ActivityTab = "today" | "all";

export default function FieldOpsPage() {
  const [officers,     setOfficers]     = useState<OfficerFieldProfile[]>([]);
  const [activity,     setActivity]     = useState<FieldActivity[]>([]);
  const [activityTab,  setActivityTab]  = useState<ActivityTab>("today");
  const [filterOfficer,setFilterOfficer]= useState("");
  const [loading,      setLoading]      = useState(true);
  const [mapOpen,      setMapOpen]      = useState(true);
  const [lastRefresh,  setLastRefresh]  = useState<Date>(new Date());

  // ── Data fetching ─────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    const [offs, acts] = await Promise.all([
      fetchOfficerFieldStatuses(),
      activityTab === "today" ? fetchTodayActivity() : fetchFieldActivity({ limit: 200 }),
    ]);
    setOfficers(offs);
    setActivity(acts);
    setLoading(false);
  }, [activityTab]);

  useEffect(() => { load(); }, [load]);

  // Full refresh every 30 s
  useEffect(() => { const id = setInterval(load, 30_000); return () => clearInterval(id); }, [load]);

  // Faster GPS-only refresh every 15 s
  useEffect(() => {
    const id = setInterval(async () => {
      const offs = await fetchOfficerFieldStatuses();
      setOfficers(offs);
      setLastRefresh(new Date());
    }, 15_000);
    return () => clearInterval(id);
  }, []);

  // ── Derived data ──────────────────────────────────────────────────────────
  // Status comes directly from staff_accounts.current_field_status — no schedule lookup.
  const activeOfficers = officers.filter((o) => o.current_field_status !== "Off Duty");
  const activeCount    = activeOfficers.length;

  const groups = (["On Scene","En Route","On Duty","Available","Break","Off Duty"] as FieldStatus[])
    .map((s) => ({
      status: s,
      items:  officers.filter((o) => (o.current_field_status || "Off Duty") === s),
    }))
    .filter((g) => g.items.length > 0);

  const filteredActivity = filterOfficer
    ? activity.filter((a) => a.officer_name.toLowerCase().includes(filterOfficer.toLowerCase()))
    : activity;
  const officerNames = [...new Set(activity.map((a) => a.officer_name))].sort();

  return (
    <AppShell
      title="Field Operations"
      action={
        <button onClick={load} style={{ background: "var(--d-teal-fill, #1a8a8a)", color: "#fff", border: "none", borderRadius: 6, padding: "8px 16px", cursor: "pointer", fontWeight: 600, fontSize: 13 }}>
          ↻ Refresh
        </button>
      }
    >
      <div style={{ padding: "24px", maxWidth: 1280, margin: "0 auto" }}>

        {/* ── Status summary bar ── */}
        <div style={{ display: "flex", gap: 12, marginBottom: 28, flexWrap: "wrap" }}>
          {(["On Duty","En Route","On Scene","Available","Break","Off Duty"] as FieldStatus[]).map((s) => {
            const count  = officers.filter((o) => (o.current_field_status || "Off Duty") === s).length;
            const colors = STATUS_COLORS[s];
            return (
              <div key={s} style={{ background: bgColor(colors.bg), border: `1px solid ${edgeColor(`${colors.dot}30`)}`, borderRadius: 8, padding: "10px 18px", minWidth: 90, textAlign: "center" }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: fgColor(colors.text) }}>{count}</div>
                <div style={{ fontSize: 11, color: fgColor(colors.text), fontWeight: 600 }}>{s}</div>
              </div>
            );
          })}
          <div style={{ background: "var(--d-surface-alt, #f0f4f8)", border: "1px solid var(--d-border, #ccc)", borderRadius: 8, padding: "10px 18px", minWidth: 90, textAlign: "center" }}>
            <div style={{ fontSize: 22, fontWeight: 700, color: "var(--d-heading, #0f2942)" }}>{activeCount}</div>
            <div style={{ fontSize: 11, color: "var(--d-heading, #0f2942)", fontWeight: 600 }}>Active</div>
          </div>
        </div>

        {/* ── Live GPS Map ── */}
        <div style={{ marginBottom: 28, border: "1px solid var(--d-border, #e0e0e0)", borderRadius: 12, overflow: "hidden" }}>
          <div
            onClick={() => setMapOpen((v) => !v)}
            style={{ padding: "12px 18px", background: "var(--d-surface-alt, #f8fafc)", borderBottom: mapOpen ? "1px solid var(--d-border, #e0e0e0)" : "none", display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer", userSelect: "none" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: "var(--d-heading, #0f2942)" }}>🗺 Live Officer Map</span>
              <span style={{ fontSize: 12, color: "var(--d-text-muted, #64748b)" }}>
                {officers.filter((o) => o.last_location_lat != null && o.current_field_status !== "Off Duty").length} officer{officers.filter((o) => o.last_location_lat != null && o.current_field_status !== "Off Duty").length !== 1 ? "s" : ""} on map
              </span>
              {officers.some((o) => o.tracking_active) && (
                <span className="pill" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 700, color: "var(--d-success-fg, #16a34a)", background: "var(--d-success-bg, #dcfce7)", padding: "2px 8px", borderRadius: 20 }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--d-success-fill, #16a34a)", animation: "gps-pulse-sm 1.5s infinite", display: "inline-block" }} />
                  GPS Active
                  <style>{`@keyframes gps-pulse-sm{0%,100%{opacity:1}50%{opacity:0.4}}`}</style>
                </span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ fontSize: 11, color: "var(--d-text-muted, #94a3b8)" }}>
                Updated {Math.round((Date.now() - lastRefresh.getTime()) / 1000)}s ago · refreshes every 15s
              </span>
              <span style={{ fontSize: 12, color: "var(--d-text-muted, #64748b)" }}>{mapOpen ? "▼" : "▶"}</span>
            </div>
          </div>
          {mapOpen && <OfficerMap officers={officers} height={460} />}
        </div>

        {/* ── Officer Status Board ── */}
        <div style={{ marginBottom: 32 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: "var(--d-heading, #0f2942)", marginBottom: 14 }}>Officer Status Board</h2>
          {loading ? (
            <p style={{ color: "var(--d-text-muted, #888)" }}>Loading…</p>
          ) : officers.length === 0 ? (
            <p style={{ color: "var(--d-text-muted, #888)" }}>No active staff found. Add staff in Admin.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {groups.map((g) => (
                <div key={g.status}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--d-text-secondary, #555)", marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.5 }}>
                    {g.status} ({g.items.length})
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
                    {g.items.map((o) => <OfficerCard key={o.id} officer={o} />)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── Activity Log ── */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: "var(--d-heading, #0f2942)" }}>Activity Log</h2>
          <div style={{ display: "flex", gap: 8 }}>
            {(["today","all"] as ActivityTab[]).map((t) => (
              <button key={t} onClick={() => setActivityTab(t)} style={{ background: activityTab === t ? "var(--d-navy-fill, #0f2942)" : "var(--d-surface-alt, #f0f4f8)", color: activityTab === t ? "#fff" : "var(--d-text-secondary, #333)", border: "1px solid var(--d-border, #ccc)", borderRadius: 6, padding: "6px 14px", cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
                {t === "today" ? "Today" : "Last 200"}
              </button>
            ))}
            <select value={filterOfficer} onChange={(e) => setFilterOfficer(e.target.value)}
              style={{ border: "1px solid var(--d-border, #ccc)", borderRadius: 6, padding: "6px 10px", fontSize: 13 }}>
              <option value="">All Officers</option>
              {officerNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--d-surface-alt, #f0f4f8)" }}>
                {["Time","Officer","Status","Location","Call","Mileage","Notes"].map((h) => (
                  <th key={h} style={{ textAlign: "left", padding: "8px 12px", fontWeight: 600, color: "var(--d-heading, #0f2942)", borderBottom: "2px solid var(--d-border, #ddd)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredActivity.length === 0 ? (
                <tr><td colSpan={7} style={{ padding: "20px 12px", color: "var(--d-text-muted, #888)", textAlign: "center" }}>No activity recorded yet.</td></tr>
              ) : filteredActivity.map((a) => {
                const colors = STATUS_COLORS[a.status as FieldStatus] ?? STATUS_COLORS["Off Duty"];
                const ts = new Date(a.recorded_at);
                return (
                  <tr key={a.id} style={{ borderBottom: "1px solid var(--d-border, #eee)" }}>
                    <td style={{ padding: "8px 12px", color: "var(--d-text-secondary, #555)", whiteSpace: "nowrap" }}>
                      {ts.toLocaleDateString()} {ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td style={{ padding: "8px 12px", fontWeight: 500 }}>{a.officer_name}</td>
                    <td style={{ padding: "8px 12px" }}>
                      <span className="pill" style={{ background: bgColor(colors.bg), color: fgColor(colors.text), borderRadius: 12, padding: "2px 10px", fontWeight: 600, fontSize: 12 }}>{a.status}</span>
                    </td>
                    <td style={{ padding: "8px 12px", color: "var(--d-text-secondary, #555)" }}>{a.location_label || "—"}</td>
                    <td style={{ padding: "8px 12px", color: "var(--d-text-secondary, #555)" }}>{a.call_number || "—"}</td>
                    <td style={{ padding: "8px 12px", color: "var(--d-text-secondary, #555)" }}>
                      {a.mileage_start != null ? `${a.mileage_start}${a.mileage_end != null ? ` → ${a.mileage_end}` : ""}` : "—"}
                    </td>
                    <td style={{ padding: "8px 12px", color: "var(--d-text-secondary, #555)" }}>{a.notes || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Daily Summary */}
        {activityTab === "today" && filteredActivity.length > 0 && (
          <div style={{ marginTop: 28 }}>
            <h2 style={{ fontSize: 16, fontWeight: 700, color: "var(--d-heading, #0f2942)", marginBottom: 14 }}>Today&apos;s Summary</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 12 }}>
              {officerNames.map((name) => {
                const acts = filteredActivity.filter((a) => a.officer_name === name);
                const statuses = [...new Set(acts.map((a) => a.status))];
                const miles = acts.reduce((sum, a) => (a.mileage_start != null && a.mileage_end != null ? sum + (a.mileage_end - a.mileage_start) : sum), 0);
                return (
                  <div key={name} style={{ background: "var(--d-surface-alt, #f8fafc)", border: "1px solid var(--d-border, #e0e0e0)", borderRadius: 8, padding: "14px 18px" }}>
                    <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>{name}</div>
                    <div style={{ fontSize: 12, color: "var(--d-text-secondary, #555)", marginBottom: 4 }}>{acts.length} check-in{acts.length !== 1 ? "s" : ""}</div>
                    <div style={{ fontSize: 12, color: "var(--d-text-secondary, #555)", marginBottom: 4 }}>Statuses: {statuses.join(", ") || "—"}</div>
                    {miles > 0 && <div style={{ fontSize: 12, color: "var(--d-text-secondary, #555)" }}>Mileage: {miles.toFixed(1)} mi</div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
