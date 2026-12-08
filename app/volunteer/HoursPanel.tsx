"use client";
// Clock in / out and My Hours, for a signed-in active volunteer on a phone.
// No Supabase client: everything goes through /api/volunteer/shifts*.
// Every request is safe to repeat (the server allows one open shift and
// treats a second clock-out as already done), so on a bad connection the
// volunteer is told to just tap again.
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import {
  formatMinutes, formatShelterTime,
  type HoursTotals, type LocationCheck, type PeriodTotals, type VolunteerShift,
} from "@/lib/volunteerHours";

interface HoursData {
  open: VolunteerShift | null;
  totals: HoursTotals;
  recent: VolunteerShift[];
  auto_close_hours: number;
  auto_closed_now: VolunteerShift[];
}

type Tone = "error" | "warning" | "info" | "success";
type Msg = { tone: Tone; text: string };

const TONE: Record<Tone, { bg: string; edge: string; fg: string }> = {
  error:   { bg: "var(--d-danger-bg, #fef2f2)",  edge: "var(--d-danger-edge, #fca5a5)",  fg: "var(--d-danger-fg, #991b1b)" },
  warning: { bg: "var(--d-warning-bg, #fffbeb)", edge: "var(--d-warning-edge, #fcd34d)", fg: "var(--d-warning-fg, #854d0e)" },
  info:    { bg: "var(--d-info-bg, #eff6ff)",    edge: "var(--d-info-edge, #bfdbfe)",    fg: "var(--d-info-fg, #1e40af)" },
  success: { bg: "var(--d-success-bg, #f0fdf4)", edge: "var(--d-success-edge, #86efac)", fg: "var(--d-success-fg, #14532d)" },
};

const NETWORK = "We couldn't reach the server, so this may not have gone through. Check your signal and tap again — you won't get a duplicate shift.";
const UNAVAILABLE = "Hours are temporarily unavailable. Please try again in a minute.";
const SIGNED_OUT = "Your sign-in has expired. Please sign in again.";

async function api(url: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> | null }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin", cache: "no-store", signal: ctrl.signal,
    });
    let data: Record<string, unknown> | null = null;
    try { data = await r.json(); } catch { data = null; }
    return { status: r.status, data };
  } catch {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function failure(status: number): string {
  if (status === 0) return NETWORK;
  if (status === 401) return SIGNED_OUT;
  return UNAVAILABLE;
}

type Located = { location: "ok"; lat: number; lng: number; accuracy_m: number } | { location: "denied" } | { location: "unavailable" };

/** Never rejects and never hangs: a phone that can't or won't give a position clocks in without one. */
function locate(): Promise<Located> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) { resolve({ location: "unavailable" }); return; }
    let done = false;
    const finish = (v: Located) => { if (!done) { done = true; resolve(v); } };
    const guard = setTimeout(() => finish({ location: "unavailable" }), 15000);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(guard); finish({ location: "ok", lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy }); },
      (e) => { clearTimeout(guard); finish({ location: e.code === 1 ? "denied" : "unavailable" }); },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  });
}

const day = (iso: string) => formatShelterTime(iso, { weekday: "short", month: "short", day: "numeric" });
const time = (iso: string) => formatShelterTime(iso, { hour: "numeric", minute: "2-digit" });
const distance = (m: number) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

function locationWarning(check: LocationCheck | null, distanceM: number | null, radiusM: number): Msg | null {
  const tail = "Staff will check this shift before its hours count.";
  if (check === "outside") return { tone: "warning", text: `You're clocked in, but your phone put you about ${distance(distanceM ?? 0)} from the shelter (the limit is ${radiusM} m). ${tail}` };
  if (check === "denied") return { tone: "warning", text: `You're clocked in without your location, because location access is turned off for this site. ${tail}` };
  if (check === "unavailable") return { tone: "warning", text: `You're clocked in, but your phone couldn't find your location. ${tail}` };
  return null;
}

function autoClosedMessage(shifts: VolunteerShift[], hours: number): Msg | null {
  if (!shifts.length) return null;
  const list = shifts.map((s) => `${day(s.clock_in)} (${time(s.clock_in)})`).join(", ");
  return { tone: "warning", text: `You didn't clock out of your shift on ${list}, so it was closed automatically after ${hours} hours. It is marked auto-closed and won't count unless staff approve it.` };
}

function Banner({ msg }: { msg: Msg }) {
  const c = TONE[msg.tone];
  return (
    <div role={msg.tone === "error" || msg.tone === "warning" ? "alert" : "status"}
      style={{ background: c.bg, border: `1px solid ${c.edge}`, color: c.fg, borderRadius: 10, padding: "10px 12px", fontSize: 14, fontWeight: 600, lineHeight: 1.45, marginBottom: 12 }}>
      {msg.text}
    </div>
  );
}

const bigButton = (tone: "start" | "stop", enabled: boolean): CSSProperties => ({
  width: "100%", minHeight: 64, border: "none", borderRadius: 14, fontSize: 20, fontWeight: 900, letterSpacing: 0.3,
  color: "#fff", cursor: enabled ? "pointer" : "default", opacity: enabled ? 1 : 0.6,
  background: tone === "start" ? "var(--d-success-fill, #16a34a)" : "var(--d-danger-fill, #dc2626)",
});

function StatusBadge({ s }: { s: VolunteerShift }) {
  const map = {
    verified: { t: "success" as Tone, label: "✓ Verified — counts" },
    pending:  { t: "warning" as Tone, label: "⏳ Pending — not counted yet" },
    rejected: { t: "error" as Tone,   label: "✕ Not approved" },
    open:     { t: "info" as Tone,    label: "● On shift now" },
  }[s.status];
  const c = TONE[map.t];
  return <span style={{ display: "inline-block", background: c.bg, border: `1px solid ${c.edge}`, color: c.fg, borderRadius: 999, padding: "2px 8px", fontSize: 12, fontWeight: 800, whiteSpace: "nowrap" }}>{map.label}</span>;
}

function TotalsTable({ totals }: { totals: HoursTotals }) {
  const rows: [string, PeriodTotals][] = [["This week", totals.week], ["This month", totals.month], ["This year", totals.year], ["All time", totals.all]];
  const cell: CSSProperties = { padding: "10px 6px", borderTop: "1px solid var(--d-border-light, #e5e7eb)", fontSize: 15 };
  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr>
          <th style={{ textAlign: "left", fontSize: 12, padding: "0 6px 6px", color: "var(--d-text-secondary, #4b5563)" }}></th>
          <th style={{ textAlign: "right", fontSize: 12, padding: "0 6px 6px", color: "var(--d-success-fg, #14532d)" }}>✓ Verified<br /><span style={{ fontWeight: 600 }}>counts</span></th>
          <th style={{ textAlign: "right", fontSize: 12, padding: "0 6px 6px", color: "var(--d-warning-fg, #854d0e)" }}>⏳ Pending<br /><span style={{ fontWeight: 600 }}>not counted yet</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, t]) => {
          const pending = t.pending + t.pending_auto_closed;
          return (
            <tr key={label}>
              <th scope="row" style={{ ...cell, textAlign: "left", fontWeight: 700, color: "var(--d-text, #0f172a)" }}>{label}</th>
              <td style={{ ...cell, textAlign: "right", fontWeight: 900, color: "var(--d-success-fg, #14532d)" }}>{formatMinutes(t.verified)}</td>
              <td style={{ ...cell, textAlign: "right", color: "var(--d-warning-fg, #854d0e)" }}>
                {formatMinutes(pending)}
                {t.pending_auto_closed > 0 && <div style={{ fontSize: 11, fontWeight: 700 }}>incl. {formatMinutes(t.pending_auto_closed)} auto-closed</div>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** canClockIn: false for an inactive volunteer, who sees their hours but cannot start a shift (the server refuses it too). */
export default function HoursPanel({ canClockIn }: { canClockIn: boolean }) {
  const [data, setData] = useState<HoursData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<"" | "locating" | "in" | "out">("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (keepMsgs = false) => {
    setLoadError("");
    const { status, data: d } = await api("/api/volunteer/shifts");
    if (status !== 200 || !d?.ok) { setLoadError(failure(status)); return; }
    const h = d as unknown as HoursData;
    setData(h);
    const auto = autoClosedMessage(h.auto_closed_now, h.auto_close_hours);
    if (!keepMsgs) setMsgs(auto ? [auto] : []);
    else if (auto) setMsgs((m) => [auto, ...m]);
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);

  const clockIn = async () => {
    setMsgs([]);
    setBusy("locating");
    const where = await locate();
    setBusy("in");
    const { status, data: d } = await api("/api/volunteer/shifts/clock-in", where);
    setBusy("");
    if ((status !== 200 && status !== 201) || !d?.ok) {
      setMsgs([{ tone: "error", text: d?.error === "not_active" ? "Your volunteer account isn't active, so you can't clock in. Please contact the shelter." : failure(status) }]);
      return;
    }
    const shift = d.shift as VolunteerShift;
    const out: Msg[] = [];
    const auto = autoClosedMessage((d.auto_closed_now as VolunteerShift[]) || [], data?.auto_close_hours ?? 8);
    if (auto) out.push(auto);
    if (d.already_open) out.push({ tone: "info", text: `You were already clocked in, since ${time(shift.clock_in)}. Clock out below when you're done.` });
    else {
      out.push({ tone: "success", text: `Clocked in at ${time(shift.clock_in)}.` });
      const warn = locationWarning(d.location_check as LocationCheck | null, d.distance_m as number | null, d.radius_m as number);
      if (warn) out.push(warn);
    }
    setMsgs(out);
    await load(true);
  };

  const clockOut = async () => {
    if (!data?.open) return;
    setMsgs([]);
    setBusy("out");
    const { status, data: d } = await api("/api/volunteer/shifts/clock-out", { shift_id: data.open.id });
    setBusy("");
    if (status === 404) { setMsgs([{ tone: "error", text: "That shift couldn't be found. Your hours have been reloaded below." }]); await load(true); return; }
    if (status !== 200 || !d?.ok) { setMsgs([{ tone: "error", text: failure(status) }]); return; }
    const shift = d.shift as VolunteerShift;
    if (d.outcome === "auto_closed") {
      setMsgs([autoClosedMessage([shift], data.auto_close_hours)!]);
    } else if (d.outcome === "already_closed") {
      setMsgs([{ tone: "info", text: `That shift was already clocked out at ${time(shift.clock_out!)}.` }]);
    } else {
      setMsgs([{ tone: "success", text: `Clocked out at ${time(shift.clock_out!)}. ${formatMinutes(shift.minutes)} — pending until staff verify it.` }]);
    }
    await load(true);
  };

  if (!data) {
    return (
      <section aria-label="Your hours" style={{ marginBottom: 16 }}>
        {loadError ? (
          <>
            <Banner msg={{ tone: "error", text: loadError }} />
            <button type="button" onClick={() => load()} style={bigButton("start", true)}>Try again</button>
          </>
        ) : <div role="status" style={{ fontSize: 15, color: "var(--d-text-secondary, #374151)", padding: "12px 0" }}>Loading your hours…</div>}
      </section>
    );
  }

  const open = data.open;
  const elapsed = open ? Math.max(0, Math.round((now - new Date(open.clock_in).getTime()) / 60000)) : 0;

  return (
    <section aria-label="Your hours" style={{ marginBottom: 16 }}>
      {msgs.map((m, i) => <Banner key={i} msg={m} />)}
      {loadError && <Banner msg={{ tone: "error", text: loadError }} />}

      <div style={{ border: "1px solid var(--d-border, #cbd5e1)", borderRadius: 14, padding: 16, marginBottom: 16, background: "var(--d-surface, #fff)" }}>
        {open ? (
          <>
            <div style={{ fontSize: 13, fontWeight: 800, color: "var(--d-info-fg, #1e40af)", textTransform: "uppercase", letterSpacing: 0.5 }}>● On shift</div>
            <div style={{ fontSize: 22, fontWeight: 900, margin: "4px 0 2px", color: "var(--d-text, #0f172a)" }}>Since {time(open.clock_in)}</div>
            <div style={{ fontSize: 15, color: "var(--d-text-secondary, #374151)", marginBottom: 14 }}>
              {day(open.clock_in)} · {formatMinutes(elapsed)} so far
            </div>
            {(open.location_check === "outside" || open.location_check === "denied" || open.location_check === "unavailable") && (
              <div style={{ fontSize: 13, color: "var(--d-warning-fg, #854d0e)", fontWeight: 700, marginBottom: 12 }}>
                ⚠ Clocked in {open.location_check === "outside" ? "away from the shelter" : "without a location"} — staff will check this shift.
              </div>
            )}
            <button type="button" disabled={!!busy} onClick={clockOut} style={bigButton("stop", !busy)}>
              {busy === "out" ? "Clocking out…" : "Clock out"}
            </button>
            <div style={{ fontSize: 12, color: "var(--d-text-secondary, #4b5563)", marginTop: 8 }}>
              Forget to clock out? After {data.auto_close_hours} hours the shift closes itself and is marked auto-closed for staff to review.
            </div>
          </>
        ) : !canClockIn ? (
          <div style={{ fontSize: 14, color: "var(--d-text-secondary, #374151)", lineHeight: 1.45 }}>
            Clocking in isn&apos;t available on this account. Your recorded hours are below.
          </div>
        ) : (
          <>
            <button type="button" disabled={!!busy} onClick={clockIn} style={bigButton("start", !busy)}>
              {busy === "locating" ? "Finding your location…" : busy === "in" ? "Clocking in…" : "Clock in"}
            </button>
            <div style={{ fontSize: 12, color: "var(--d-text-secondary, #4b5563)", marginTop: 8, lineHeight: 1.45 }}>
              Your phone will ask to share your location, to confirm you're at the shelter. You can say no — you'll still be clocked in, and staff will check the shift.
            </div>
          </>
        )}
      </div>

      <h2 style={{ fontSize: 17, fontWeight: 900, margin: "0 0 6px", color: "var(--d-text, #0f172a)" }}>My hours</h2>
      <div style={{ fontSize: 13, color: "var(--d-text-secondary, #374151)", lineHeight: 1.5, marginBottom: 10 }}>
        Only <strong>verified</strong> hours count — for school, court-ordered or service hours letters. <strong>Pending</strong> hours are waiting for staff to check them and don&apos;t count yet.
      </div>
      <TotalsTable totals={data.totals} />

      <h3 style={{ fontSize: 15, fontWeight: 900, margin: "18px 0 6px", color: "var(--d-text, #0f172a)" }}>Recent shifts</h3>
      {data.recent.length === 0 ? (
        <div style={{ fontSize: 14, color: "var(--d-text-secondary, #4b5563)" }}>No shifts clocked from this portal yet.</div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {data.recent.map((s) => (
            <li key={s.id} style={{ borderTop: "1px solid var(--d-border-light, #e5e7eb)", padding: "10px 0" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 800, fontSize: 15, color: "var(--d-text, #0f172a)" }}>{day(s.clock_in)}</span>
                <span style={{ fontWeight: 800, fontSize: 15, color: "var(--d-text, #0f172a)" }}>{formatMinutes(s.minutes)}</span>
              </div>
              <div style={{ fontSize: 13, color: "var(--d-text-secondary, #4b5563)", margin: "2px 0 6px" }}>
                {time(s.clock_in)} – {s.clock_out ? time(s.clock_out) : "…"}{s.source === "kiosk" ? " · kiosk" : ""}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <StatusBadge s={s} />
                {s.auto_closed && (
                  <span style={{ display: "inline-block", background: TONE.warning.bg, border: `1px solid ${TONE.warning.edge}`, color: TONE.warning.fg, borderRadius: 999, padding: "2px 8px", fontSize: 12, fontWeight: 800 }}>
                    Auto-closed: no clock-out
                  </span>
                )}
              </div>
              {s.status === "rejected" && s.review_note && (
                <div style={{ fontSize: 13, color: "var(--d-danger-fg, #991b1b)", marginTop: 6 }}>Staff note: {s.review_note}</div>
              )}
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={() => load()} disabled={!!busy}
        style={{ marginTop: 12, width: "100%", minHeight: 44, borderRadius: 10, border: "1px solid var(--d-border, #cbd5e1)", background: "var(--d-surface, #fff)", color: "var(--d-text, #0f172a)", fontWeight: 700, fontSize: 15 }}>
        Refresh
      </button>
    </section>
  );
}
