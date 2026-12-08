"use client";
// Staff hours list for volunteer shifts clocked from the portal. Hours count
// as soon as they're logged; staff look at exceptions and correct them here.
// Flags mean "worth a look", never "blocked". Every edit and deletion is
// recorded by the database (who, when, old and new values) and shown under
// History. No Supabase client: reads and writes go through
// /api/volunteer/staff/shifts*, which check the signed staff session and an
// exact role on every request.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AppShell from "@/components/layout/AppShell";
import { getSessionToken } from "@/lib/auth";
import {
  formatMinutes, formatShelterTime, fromShelterWallTime, shelterDate, toShelterWallTime,
  type LocationCheck,
} from "@/lib/volunteerHours";

interface Item {
  id: string;
  volunteer_id: string;
  volunteer_name: string;
  clock_in: string;
  clock_out: string | null;
  minutes: number | null;
  source: string;
  location_check: LocationCheck | null;
  distance_m: number | null;
  accuracy_m: number | null;
  auto_closed: boolean;
  flags: ("auto_closed" | "outside_geofence" | "no_location")[];
  note: string | null;
  edits: number;
  last_edited_at: string | null;
}
interface ListData {
  filters: { volunteer_id: string | null; from: string; to: string };
  items: Item[];
  truncated: boolean;
  total_minutes: number;
  volunteers: { id: string; name: string; status: string }[];
  radius_m: number;
  geofence_set: boolean;
  auto_close_hours: number;
}
interface AuditEntry {
  action: "edit" | "delete";
  changed_at: string;
  changed_by_username: string | null;
  changed_by_role: string | null;
  db_role: string;
  reason: string | null;
  old_values: Record<string, unknown>;
  new_values: Record<string, unknown> | null;
}

const when = (iso: string, o: Intl.DateTimeFormatOptions) => formatShelterTime(iso, o);
const dateTime = (iso: string) => when(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const dist = (m: number) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

async function staffApi(url: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> | null }> {
  try {
    const r = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", "x-staff-token": getSessionToken() || "" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    let data: Record<string, unknown> | null = null;
    try { data = await r.json(); } catch { data = null; }
    return { status: r.status, data };
  } catch {
    return { status: 0, data: null };
  }
}

function errorText(status: number, data: Record<string, unknown> | null): string {
  if (status === 0) return "Couldn't reach the server. Check the connection and try again.";
  if (status === 401) return "Your session has expired. Sign in again.";
  if (status === 403) return String(data?.error || "Your role can't manage volunteer hours.");
  if (status === 404) return "That shift no longer exists. The list has been reloaded.";
  if (status === 409) return "This shift can't be deleted: an animal activity is logged against it.";
  if (status === 422) return String(data?.message || "Those times aren't valid.");
  if (status === 400) return "That request wasn't valid. Check the dates and try again.";
  return `Volunteer hours are unavailable right now (HTTP ${status}). Try again in a minute.`;
}

const TONES = {
  warning: { background: "var(--d-warning-bg)", border: "1px solid var(--d-warning-edge)", color: "var(--d-warning-fg)" },
  info:    { background: "var(--d-info-bg)",    border: "1px solid var(--d-info-edge)",    color: "var(--d-info-fg)" },
  neutral: { background: "var(--d-neutral-bg)", border: "1px solid var(--d-neutral-edge)", color: "var(--d-neutral-fg)" },
} as const;

function Tag({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  return (
    <span style={{ display: "inline-block", fontSize: 11, fontWeight: 800, borderRadius: 999, padding: "2px 8px", marginRight: 4, marginBottom: 2, ...TONES[tone] }}>
      {children}
    </span>
  );
}

function Flags({ s, radius, autoHours }: { s: Item; radius: number; autoHours: number }) {
  return (
    <>
      {!s.clock_out && <Tag tone="info">On shift now</Tag>}
      {s.location_check === "outside" && <Tag tone="warning">Outside geofence: {dist(s.distance_m ?? 0)} away (limit {radius} m{s.accuracy_m != null ? `, GPS ±${s.accuracy_m} m` : ""})</Tag>}
      {s.location_check === "denied" && <Tag tone="warning">No location: refused on the phone</Tag>}
      {s.location_check === "unavailable" && <Tag tone="warning">No location: phone couldn&apos;t get one</Tag>}
      {s.auto_closed && <Tag tone="warning">Auto-closed after {autoHours} h: no clock-out</Tag>}
      {s.location_check === "no_geofence" && <Tag tone="neutral">Shelter location not set: not checked</Tag>}
      {s.edits > 0 && <Tag tone="neutral">Edited{s.edits > 1 ? ` ×${s.edits}` : ""}{s.last_edited_at ? ` · ${when(s.last_edited_at, { month: "short", day: "numeric" })}` : ""}</Tag>}
      {s.location_check === "inside" && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>At shelter ({dist(s.distance_m ?? 0)})</span>}
    </>
  );
}

const FIELD_LABELS: Record<string, string> = { clock_in: "Clock-in", clock_out: "Clock-out", notes: "Note" };
function fmtValue(key: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "(none)";
  if ((key === "clock_in" || key === "clock_out" || key.endsWith("_at")) && typeof v === "string") return dateTime(v);
  return String(v);
}

function History({ entries }: { entries: AuditEntry[] | null }) {
  if (!entries) return <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Loading history…</div>;
  if (!entries.length) return <div style={{ fontSize: 13, color: "var(--text-muted)" }}>No edits recorded. This shift is as the volunteer logged it.</div>;
  return (
    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.5 }}>
      {entries.map((e, i) => {
        const who = e.changed_by_username ? `${e.changed_by_username}${e.changed_by_role ? ` (${e.changed_by_role})` : ""}` : `database role ${e.db_role} (outside the app)`;
        const keys = Object.keys(e.old_values).filter((k) => k in FIELD_LABELS);
        return (
          <li key={i}>
            <strong>{dateTime(e.changed_at)}</strong> — {who} {e.action === "delete" ? "deleted the shift" : "changed"}
            {e.action === "edit" && keys.map((k) => (
              <div key={k} style={{ marginLeft: 8 }}>{FIELD_LABELS[k]}: {fmtValue(k, e.old_values[k])} → {fmtValue(k, e.new_values?.[k])}</div>
            ))}
            {e.reason && <div style={{ marginLeft: 8 }}>Reason: {e.reason}</div>}
          </li>
        );
      })}
    </ul>
  );
}

function EditPanel({ s, busy, onSave, onCancel }: { s: Item; busy: boolean; onSave: (body: Record<string, unknown>) => void; onCancel: () => void }) {
  const [clockIn, setClockIn] = useState(toShelterWallTime(s.clock_in));
  const [clockOut, setClockOut] = useState(s.clock_out ? toShelterWallTime(s.clock_out) : "");
  const [note, setNote] = useState(s.note ?? "");
  const [history, setHistory] = useState<AuditEntry[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    staffApi(`/api/volunteer/staff/shifts/history?id=${encodeURIComponent(s.id)}`).then(({ status, data }) => {
      if (status === 200 && data?.ok) setHistory(data.history as AuditEntry[]);
      else setHistoryError(errorText(status, data));
    });
  }, [s.id]);

  const save = () => {
    setLocalError("");
    const body: Record<string, unknown> = { id: s.id };
    if (clockIn !== toShelterWallTime(s.clock_in)) {
      const d = fromShelterWallTime(clockIn);
      if (!d) { setLocalError("Enter a valid clock-in date and time."); return; }
      body.clock_in = d.toISOString();
    }
    if (clockOut !== (s.clock_out ? toShelterWallTime(s.clock_out) : "")) {
      if (!clockOut) { setLocalError("A clock-out can be changed but not removed."); return; }
      const d = fromShelterWallTime(clockOut);
      if (!d) { setLocalError("Enter a valid clock-out date and time."); return; }
      body.clock_out = d.toISOString();
    }
    if (note.trim() !== (s.note ?? "")) body.note = note.trim();
    if (Object.keys(body).length === 1) { setLocalError("Nothing has changed."); return; }
    onSave(body);
  };

  return (
    <div style={{ flexBasis: "100%", borderTop: "1px solid var(--border-light)", paddingTop: 10, marginTop: 4 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 8 }}>
        <label style={{ fontSize: 13, fontWeight: 600 }}>Clock-in (shelter time)<br />
          <input type="datetime-local" className="form-input" value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
        </label>
        <label style={{ fontSize: 13, fontWeight: 600 }}>Clock-out (shelter time)<br />
          <input type="datetime-local" className="form-input" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
        </label>
      </div>
      <label style={{ fontSize: 13, fontWeight: 600, display: "block" }}>Note (staff only — the volunteer doesn&apos;t see it)
        <textarea className="form-input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
      </label>
      {localError && <div role="alert" style={{ color: "var(--d-danger-fg)", fontSize: 13, fontWeight: 600, margin: "6px 0" }}>{localError}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0 12px" }}>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={onCancel}>Cancel</button>
        <span style={{ fontSize: 12, color: "var(--text-muted)", alignSelf: "center" }}>Saved changes are recorded with your name and the old values.</span>
      </div>
      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4 }}>History</div>
      {historyError ? <div role="alert" style={{ fontSize: 13, color: "var(--d-danger-fg)" }}>{historyError}</div> : <History entries={history} />}
    </div>
  );
}

export default function VolunteerHoursPage() {
  const today = shelterDate(new Date());
  const [volunteerId, setVolunteerId] = useState("");
  const [from, setFrom] = useState(shelterDate(new Date(Date.now() - 29 * 86400_000)));
  const [to, setTo] = useState(today);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [list, setList] = useState<ListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const q = new URLSearchParams({ from, to, ...(volunteerId ? { volunteer_id: volunteerId } : {}) });
    const { status, data } = await staffApi(`/api/volunteer/staff/shifts?${q}`);
    setLoading(false);
    if (status !== 200 || !data?.ok) { setError(errorText(status, data)); return; }
    setList(data as unknown as ListData);
  }, [from, to, volunteerId]);

  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => (list?.items ?? []).filter((i) => !flaggedOnly || i.flags.length > 0), [list, flaggedOnly]);
  const flaggedCount = (list?.items ?? []).filter((i) => i.flags.length > 0).length;

  const save = async (body: Record<string, unknown>) => {
    setBusy(true); setError(""); setNotice("");
    const { status, data } = await staffApi("/api/volunteer/staff/shifts/edit", body);
    setBusy(false);
    if (status !== 200 || !data?.ok) { setError(errorText(status, data)); if (status === 404) { setEditing(null); await load(); } return; }
    setNotice("Shift updated. The change is recorded in its history.");
    setEditing(null);
    await load();
  };

  const remove = async (id: string) => {
    setBusy(true); setError(""); setNotice("");
    const { status, data } = await staffApi("/api/volunteer/staff/shifts/delete", { id, reason: reason.trim() || undefined });
    setBusy(false);
    if (status !== 200 || !data?.ok) { setError(errorText(status, data)); if (status === 404) { setDeleting(null); await load(); } return; }
    setNotice("Shift deleted. A full copy is kept in the audit record, so it can be restored if this was a mistake.");
    setDeleting(null); setReason("");
    await load();
  };

  return (
    <AppShell title="Volunteer Hours">
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <Link href="/volunteers" className="btn btn-secondary btn-sm">← Volunteers</Link>
        <button className="btn btn-secondary btn-sm" onClick={load} disabled={loading || busy}>{loading ? "Loading…" : "↻ Refresh"}</button>
      </div>

      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 12px", maxWidth: 760, lineHeight: 1.5 }}>
        Shifts clocked from the volunteer portal. Hours count as soon as they&apos;re logged. Flags mean a shift is worth a look,
        not that it&apos;s blocked. Correct or delete a shift here; every change is recorded with who made it and the old values.
        Kiosk hours are recorded separately and aren&apos;t listed.
      </p>

      <div className="card" style={{ padding: 12, marginBottom: 12, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ fontSize: 13, fontWeight: 600 }}>Volunteer<br />
          <select className="form-input" value={volunteerId} onChange={(e) => setVolunteerId(e.target.value)} style={{ minWidth: 200 }}>
            <option value="">All volunteers</option>
            {(list?.volunteers ?? []).map((v) => <option key={v.id} value={v.id}>{v.name}{v.status !== "active" ? ` (${v.status})` : ""}</option>)}
          </select>
        </label>
        <label style={{ fontSize: 13, fontWeight: 600 }}>From<br />
          <input type="date" className="form-input" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label style={{ fontSize: 13, fontWeight: 600 }}>To<br />
          <input type="date" className="form-input" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, minHeight: 40 }}>
          <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} style={{ width: 18, height: 18 }} />
          Flagged only ({flaggedCount})
        </label>
      </div>

      {error && <div role="alert" style={{ background: "var(--d-danger-bg)", border: "1px solid var(--d-danger-edge)", color: "var(--d-danger-fg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontWeight: 600 }}>{error}</div>}
      {notice && <div role="status" style={{ background: "var(--d-success-bg)", border: "1px solid var(--d-success-edge)", color: "var(--d-success-fg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontWeight: 600 }}>{notice}</div>}
      {list && !list.geofence_set && (
        <div role="status" style={{ background: "var(--d-warning-bg)", border: "1px solid var(--d-warning-edge)", color: "var(--d-warning-fg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontSize: 13 }}>
          The shelter&apos;s location isn&apos;t set, so clock-ins can&apos;t be checked against the {list.radius_m} m geofence.
        </div>
      )}
      {list && (
        <div style={{ fontSize: 14, marginBottom: 8 }}>
          <strong>{list.items.length}</strong> shift{list.items.length === 1 ? "" : "s"} · <strong>{formatMinutes(list.total_minutes)}</strong> total
          {list.truncated && <span style={{ color: "var(--d-warning-fg)" }}> · showing the newest {list.items.length}; narrow the dates to see the rest (the total covers only these)</span>}
        </div>
      )}

      {list && items.length === 0 && !loading && (
        <div className="card" style={{ padding: 20, textAlign: "center", color: "var(--text-secondary)" }}>
          {flaggedOnly ? "No flagged shifts in this range." : "No shifts in this range."}
        </div>
      )}

      <div style={{ display: "grid", gap: 8 }}>
        {items.map((s) => (
          <div key={s.id} className="card" style={{ padding: 12, display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap",
            borderLeft: s.flags.length ? "4px solid var(--d-warning-edge)" : undefined }}>
            <div style={{ flex: "1 1 260px", minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 15 }}>{s.volunteer_name}</div>
              <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                {when(s.clock_in, { weekday: "short", month: "short", day: "numeric", year: "numeric" })} · {when(s.clock_in, { hour: "numeric", minute: "2-digit" })}–{s.clock_out ? when(s.clock_out, { hour: "numeric", minute: "2-digit" }) : "…"}
                {" · "}<strong>{s.minutes == null ? "open" : formatMinutes(s.minutes)}</strong> · {s.source === "app" ? "Phone" : "Kiosk"}
              </div>
              <div style={{ marginTop: 4 }}><Flags s={s} radius={list!.radius_m} autoHours={list!.auto_close_hours} /></div>
              {s.note && <div style={{ fontSize: 13, marginTop: 4 }}><strong>Note:</strong> {s.note}</div>}
            </div>
            {editing !== s.id && deleting !== s.id && (
              <div style={{ display: "flex", gap: 6 }}>
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setEditing(s.id); setDeleting(null); }}>Edit</button>
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setDeleting(s.id); setEditing(null); setReason(""); }}>Delete</button>
              </div>
            )}
            {editing === s.id && <EditPanel s={s} busy={busy} onSave={save} onCancel={() => setEditing(null)} />}
            {deleting === s.id && (
              <div style={{ flexBasis: "100%", borderTop: "1px solid var(--border-light)", paddingTop: 10 }}>
                <div style={{ fontWeight: 800, marginBottom: 6 }}>Delete this shift ({s.minutes == null ? "open" : formatMinutes(s.minutes)})?</div>
                <label htmlFor={`reason-${s.id}`} style={{ fontSize: 13, color: "var(--text-secondary)" }}>Reason (recorded with the deletion):</label>
                <textarea id={`reason-${s.id}`} className="form-input" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: "100%", margin: "6px 0 10px" }} />
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => remove(s.id)}>{busy ? "Deleting…" : "Delete shift"}</button>
                  <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setDeleting(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </AppShell>
  );
}
