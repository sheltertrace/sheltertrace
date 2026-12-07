"use client";
// Staff verification queue for volunteer shifts clocked from the portal.
// Unverified hours don't count anywhere until a shift is verified here.
// No Supabase client: reads and writes go through /api/volunteer/staff/*,
// which check the signed staff session and an exact role on every request.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AppShell from "@/components/layout/AppShell";
import { getSessionToken } from "@/lib/auth";
import { formatMinutes, formatShelterTime, type LocationCheck } from "@/lib/volunteerHours";

interface QueueItem {
  id: string;
  volunteer_name: string;
  clock_in: string;
  clock_out: string;
  minutes: number;
  source: string;
  location_check: LocationCheck | null;
  distance_m: number | null;
  accuracy_m: number | null;
  auto_closed: boolean;
}
interface Queue { items: QueueItem[]; truncated: boolean; open_now: number; radius_m: number; geofence_set: boolean; auto_close_hours: number }

const when = (iso: string, o: Intl.DateTimeFormatOptions) => formatShelterTime(iso, o);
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
  if (status === 403) return String(data?.error || "Your role can't review volunteer hours.");
  return `Volunteer hours are unavailable right now (HTTP ${status}). Try again in a minute.`;
}

const FLAG_TONES = {
  warning: { bg: "var(--d-warning-bg)", edge: "var(--d-warning-edge)", fg: "var(--d-warning-fg)" },
  danger:  { bg: "var(--d-danger-bg)",  edge: "var(--d-danger-edge)",  fg: "var(--d-danger-fg)" },
  neutral: { bg: "var(--d-neutral-bg)", edge: "var(--d-neutral-edge)", fg: "var(--d-neutral-fg)" },
};

function Flag({ tone, children }: { tone: keyof typeof FLAG_TONES; children: React.ReactNode }) {
  const c = FLAG_TONES[tone];
  return (
    <span style={{ display: "inline-block", fontSize: 11, fontWeight: 800, borderRadius: 999, padding: "2px 8px", marginRight: 4, marginBottom: 2,
      background: c.bg, border: `1px solid ${c.edge}`, color: c.fg }}>
      {children}
    </span>
  );
}

function Flags({ s, radius, autoHours }: { s: QueueItem; radius: number; autoHours: number }) {
  return (
    <>
      {s.auto_closed && <Flag tone="danger">Auto-closed after {autoHours} h: no clock-out</Flag>}
      {s.location_check === "outside" && <Flag tone="warning">Outside geofence: {dist(s.distance_m ?? 0)} away (limit {radius} m{s.accuracy_m != null ? `, GPS ±${s.accuracy_m} m` : ""})</Flag>}
      {s.location_check === "denied" && <Flag tone="warning">Location refused</Flag>}
      {s.location_check === "unavailable" && <Flag tone="warning">No location (phone couldn&apos;t get one)</Flag>}
      {s.location_check === "no_geofence" && <Flag tone="neutral">Shelter location not set: not checked</Flag>}
      {s.location_check === "inside" && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>At shelter ({dist(s.distance_m ?? 0)})</span>}
      {s.source === "kiosk" && !s.auto_closed && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Kiosk</span>}
    </>
  );
}

export default function VolunteerHoursQueuePage() {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const { status, data } = await staffApi("/api/volunteer/staff/shifts");
    setLoading(false);
    if (status !== 200 || !data?.ok) { setError(errorText(status, data)); return; }
    const q = data as unknown as Queue;
    setQueue(q);
    setSelected((prev) => new Set([...prev].filter((id) => q.items.some((i) => i.id === id))));
  }, []);

  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => queue?.items ?? [], [queue]);
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const review = async (ids: string[], action: "verify" | "reject", reviewNote: string) => {
    setBusy(true); setError(""); setNotice("");
    const { status, data } = await staffApi("/api/volunteer/staff/shifts/review", { ids, action, note: reviewNote || undefined });
    setBusy(false);
    if (status !== 200 || !data?.ok) { setError(errorText(status, data)); return; }
    const done = (data.reviewed as string[]).length, skipped = (data.skipped as string[]).length;
    setNotice(`${action === "verify" ? "Verified" : "Rejected"} ${done} shift${done === 1 ? "" : "s"}.` +
      (skipped ? ` ${skipped} skipped: already reviewed by someone else, or no longer in the queue.` : ""));
    setRejecting(null); setNote("");
    setSelected(new Set());
    await load();
  };

  const selectedIds = items.filter((i) => selected.has(i.id)).map((i) => i.id);
  const selectedMinutes = items.filter((i) => selected.has(i.id)).reduce((a, i) => a + i.minutes, 0);

  return (
    <AppShell title="Verify Volunteer Hours">
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <Link href="/volunteers" className="btn btn-secondary btn-sm">← Volunteers</Link>
        <button className="btn btn-secondary btn-sm" onClick={load} disabled={loading || busy}>{loading ? "Loading…" : "↻ Refresh"}</button>
      </div>

      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 12px", maxWidth: 760, lineHeight: 1.5 }}>
        Shifts clocked from the volunteer portal. Hours count toward a volunteer&apos;s verified total only after they are verified here.
        Flagged shifts need a closer look. Kiosk hours are recorded separately and are not in this queue.
      </p>

      {error && <div role="alert" className="alert" style={{ background: "var(--d-danger-bg)", border: "1px solid var(--d-danger-edge)", color: "var(--d-danger-fg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontWeight: 600 }}>{error}</div>}
      {notice && <div role="status" style={{ background: "var(--d-success-bg)", border: "1px solid var(--d-success-edge)", color: "var(--d-success-fg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontWeight: 600 }}>{notice}</div>}
      {queue && !queue.geofence_set && (
        <div role="status" style={{ background: "var(--d-warning-bg)", border: "1px solid var(--d-warning-edge)", color: "var(--d-warning-fg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontSize: 13 }}>
          The shelter&apos;s location isn&apos;t set, so clock-ins can&apos;t be checked against the {queue.radius_m} m geofence.
        </div>
      )}
      {queue?.truncated && <div role="status" style={{ fontSize: 13, color: "var(--d-warning-fg)", marginBottom: 8 }}>Showing the oldest {items.length}. Review these to see more.</div>}
      {queue && queue.open_now > 0 && <div style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 8 }}>{queue.open_now} volunteer{queue.open_now === 1 ? " is" : "s are"} on shift now (not shown until they clock out).</div>}

      {queue && items.length === 0 && !loading && (
        <div className="card" style={{ padding: 20, textAlign: "center", color: "var(--text-secondary)" }}>No shifts waiting for verification.</div>
      )}

      {items.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8, position: "sticky", top: 0, background: "var(--bg)", padding: "6px 0", zIndex: 1 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, fontWeight: 600, minHeight: 40 }}>
              <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((i) => i.id)))} style={{ width: 20, height: 20 }} />
              Select all ({items.length})
            </label>
            <button className="btn btn-primary btn-sm" disabled={!selectedIds.length || busy} onClick={() => review(selectedIds, "verify", "")}>
              ✓ Verify {selectedIds.length || ""}{selectedIds.length ? ` (${formatMinutes(selectedMinutes)})` : ""}
            </button>
            <button className="btn btn-secondary btn-sm" disabled={!selectedIds.length || busy} onClick={() => { setRejecting(selectedIds); setNote(""); }}>
              ✕ Reject {selectedIds.length || ""}
            </button>
          </div>

          {rejecting && (
            <div className="card" style={{ padding: 14, marginBottom: 12, border: "1px solid var(--d-danger-edge)" }}>
              <div style={{ fontWeight: 800, marginBottom: 6 }}>Reject {rejecting.length} shift{rejecting.length === 1 ? "" : "s"}?</div>
              <label htmlFor="reject-note" style={{ fontSize: 13, color: "var(--text-secondary)" }}>Note (optional — the volunteer will see it):</label>
              <textarea id="reject-note" className="form-input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%", margin: "6px 0 10px" }} />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => review(rejecting, "reject", note.trim())}>{busy ? "Rejecting…" : "Reject"}</button>
                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setRejecting(null); setNote(""); }}>Cancel</button>
              </div>
            </div>
          )}

          <div style={{ display: "grid", gap: 8 }}>
            {items.map((s) => (
              <div key={s.id} className="card" style={{ padding: 12, display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap",
                borderLeft: s.auto_closed || (s.location_check && s.location_check !== "inside" && s.location_check !== "no_geofence") ? "4px solid var(--d-warning-edge)" : undefined }}>
                <input type="checkbox" aria-label={`Select ${s.volunteer_name} ${when(s.clock_in, { month: "short", day: "numeric" })}`} checked={selected.has(s.id)} onChange={() => toggle(s.id)} style={{ width: 20, height: 20, marginTop: 2 }} />
                <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: 15 }}>{s.volunteer_name}</div>
                  <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                    {when(s.clock_in, { weekday: "short", month: "short", day: "numeric", year: "numeric" })} · {when(s.clock_in, { hour: "numeric", minute: "2-digit" })}–{when(s.clock_out, { hour: "numeric", minute: "2-digit" })}
                    {" · "}<strong>{formatMinutes(s.minutes)}</strong> · {s.source === "app" ? "Phone" : "Kiosk"}
                  </div>
                  <div style={{ marginTop: 4 }}><Flags s={s} radius={queue!.radius_m} autoHours={queue!.auto_close_hours} /></div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => review([s.id], "verify", "")}>✓ Verify</button>
                  <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setRejecting([s.id]); setNote(""); }}>✕ Reject</button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </AppShell>
  );
}
