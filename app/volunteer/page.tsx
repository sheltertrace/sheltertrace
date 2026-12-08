"use client";
// Volunteer portal sign-in: email → 6-digit emailed code → session cookie.
// The browser has no Supabase client here. Every read and write goes through
// /api/volunteer/*, which runs on the server with the service-role key.
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { AGENCY_NAME } from "@/lib/shelterInfo";
import HoursPanel from "./HoursPanel";
import { forgetEmail, getRememberedEmail, rememberEmail } from "@/lib/volunteerRememberedEmail";
import {
  accountStatusMessage, CODE_SENT, loginErrorMessage, NO_CODE_HELP, showsHours, SIGN_OUT_EVERYWHERE_FAILED, UNAVAILABLE,
  type LoginResponse, type LoginStep,
} from "@/lib/volunteerLoginMessages";

interface Volunteer {
  first_name: string;
  last_name: string;
  email: string;
  status: string;
  handling_level: number;
  volunteer_since: string | null;
}

type Screen = "checking" | "session-error" | "email" | "code" | "portal";

async function call(step: LoginStep, url: string, init?: RequestInit): Promise<{ res: LoginResponse; data: Record<string, unknown> | null }> {
  try {
    const r = await fetch(url, { ...init, headers: { "Content-Type": "application/json" }, credentials: "same-origin", cache: "no-store" });
    let data: Record<string, unknown> | null = null;
    try { data = await r.json(); } catch { data = null; }
    return { res: { status: r.status, body: data as LoginResponse["body"] }, data };
  } catch {
    return { res: { status: 0 }, data: null };
  }
}

const page: CSSProperties = {
  minHeight: "100vh", background: "linear-gradient(135deg, #f0fdf4 0%, #dcfce7 50%, #d1fae5 100%)",
  display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
  padding: 24, fontFamily: "system-ui, -apple-system, sans-serif", color: "var(--d-text, #0f172a)",
};
const card: CSSProperties = { background: "var(--d-surface, #fff)", borderRadius: 20, padding: "28px 24px", boxShadow: "0 4px 24px rgba(0,0,0,0.08)" };
const label: CSSProperties = { display: "block", fontSize: 13, fontWeight: 700, color: "var(--d-text-secondary, #374151)", marginBottom: 6 };
const input: CSSProperties = { width: "100%", boxSizing: "border-box", padding: "12px 14px", fontSize: 16, border: "1.5px solid var(--d-border, #cbd5e1)", borderRadius: 10, color: "var(--d-text, #0f172a)", background: "var(--d-surface, #fff)" };
const primary = (enabled: boolean): CSSProperties => ({
  width: "100%", padding: "14px", border: "none", borderRadius: 12, fontSize: 16, fontWeight: 800,
  background: enabled ? "var(--d-success-fill, #16a34a)" : "var(--d-surface-alt, #d1d5db)", color: enabled ? "#fff" : "var(--d-text-muted, #6b7280)", cursor: enabled ? "pointer" : "default",
});
const linkButton: CSSProperties = { background: "none", border: "none", color: "var(--d-success-fg, #15803d)", fontWeight: 700, fontSize: 14, cursor: "pointer", padding: 0, textDecoration: "underline" };
// Plain, quiet text link; padded to a 44px touch target without looking like a button.
const smallLink: CSSProperties = { background: "none", border: "none", color: "var(--d-text-secondary, #4b5563)", fontWeight: 600, fontSize: 13, cursor: "pointer", padding: "12px 0", minHeight: 44, textDecoration: "underline" };

function Alert({ text, tone = "error" }: { text: string; tone?: "error" | "info" }) {
  const c = tone === "error" ? { bg: "var(--d-danger-bg, #fef2f2)", edge: "var(--d-danger-edge, #fca5a5)", fg: "var(--d-danger-fg, #991b1b)" } : { bg: "var(--d-success-bg, #f0fdf4)", edge: "var(--d-success-edge, #86efac)", fg: "var(--d-success-fg, #14532d)" };
  return (
    <div role={tone === "error" ? "alert" : "status"} style={{ background: c.bg, border: `1px solid ${c.edge}`, color: c.fg, borderRadius: 10, padding: "10px 12px", fontSize: 14, fontWeight: 600, marginBottom: 16, lineHeight: 1.45 }}>
      {text}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div style={page}>
      <div style={{ width: "100%", maxWidth: 420 }}>
        <div style={{ textAlign: "center", marginBottom: 28 }}>
          <div style={{ fontSize: 44, marginBottom: 6 }} aria-hidden>🐾</div>
          <h1 style={{ fontSize: 26, fontWeight: 900, color: "var(--d-success-fg, #14532d)", margin: 0 }}>Volunteer Portal</h1>
          <div style={{ fontSize: 14, color: "var(--d-success-fg, #15803d)", marginTop: 4 }}>{AGENCY_NAME}</div>
        </div>
        <div style={card}>{children}</div>
      </div>
    </div>
  );
}

export default function VolunteerPortalPage() {
  const [screen, setScreen] = useState<Screen>("checking");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [volunteer, setVolunteer] = useState<Volunteer | null>(null);
  const [announcements, setAnnouncements] = useState<string | null>(null);
  const [announcementsError, setAnnouncementsError] = useState(false);
  const [canClockIn, setCanClockIn] = useState(false);
  // True while the email field holds the address remembered on this device (shows "Not you?").
  const [remembered, setRemembered] = useState(false);

  useEffect(() => {
    const saved = getRememberedEmail();
    if (saved) { setEmail((cur) => cur || saved); setRemembered(true); }
  }, []);

  const notYou = () => {
    forgetEmail();
    setEmail(""); setRemembered(false); setError(""); setNotice("");
  };

  const checkSession = useCallback(async () => {
    setScreen("checking");
    setError("");
    const { res, data } = await call("session", "/api/volunteer/me");
    if (res.status === 200 && data?.volunteer) {
      setVolunteer(data.volunteer as Volunteer);
      setCanClockIn(data.can_clock_in === true);
      setAnnouncements((data.announcements as string | null) ?? null);
      setAnnouncementsError(!!data.announcements_error);
      setScreen("portal");
      return;
    }
    const msg = loginErrorMessage("session", res);
    if (msg) { setError(msg); setScreen("session-error"); return; }
    setScreen("email");
  }, []);

  useEffect(() => { checkSession(); }, [checkSession]);

  const requestCode = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true); setError(""); setNotice("");
    const sentTo = email.trim();
    const { res } = await call("request", "/api/volunteer/request-code", { method: "POST", body: JSON.stringify({ email: sentTo }) });
    setBusy(false);
    const msg = loginErrorMessage("request", res);
    if (msg) { setError(msg); return; }
    setCode("");
    setNotice(CODE_SENT(sentTo));
    setScreen("code");
  };

  const verifyCode = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    const { res, data } = await call("verify", "/api/volunteer/verify-code", { method: "POST", body: JSON.stringify({ email: email.trim(), code: code.trim() }) });
    setBusy(false);
    const msg = loginErrorMessage("verify", res);
    if (msg) { setError(msg); return; }
    rememberEmail(email); // only the address: the session is an httpOnly cookie, the code is spent
    setRemembered(true);
    setNotice("");
    if (data?.volunteer) setVolunteer(data.volunteer as Volunteer);
    await checkSession();
  };

  const signOut = async () => {
    setBusy(true);
    const { res } = await call("logout", "/api/volunteer/logout", { method: "POST" });
    setBusy(false);
    // Never reached the server: the session cookie is still set, so stay signed in and say so.
    if (res.status === 0) { setError(loginErrorMessage("logout", res) || ""); return; }
    setVolunteer(null); setCode(""); setNotice("");
    setError(loginErrorMessage("logout", res) || "");
    setScreen("email");
  };

  // Lost phone: ends this volunteer's sessions on every device, this one included.
  const signOutEverywhere = async () => {
    if (!window.confirm("Sign out of the volunteer portal on every phone and computer? You'll need an emailed code to sign in again.")) return;
    setBusy(true);
    const { res } = await call("logout", "/api/volunteer/logout-all", { method: "POST" });
    setBusy(false);
    // Signed out (or already was): forget the address on this device too.
    if ((res.status === 200 && res.body?.ok) || res.status === 401) {
      forgetEmail();
      setEmail(""); setRemembered(false);
      setVolunteer(null); setCode("");
      setError("");
      setNotice(res.status === 200 ? "You're signed out on every device." : "");
      setScreen("email");
      return;
    }
    setError(SIGN_OUT_EVERYWHERE_FAILED); // still signed in here, so the address stays too
  };

  if (screen === "checking") {
    return <Shell><div role="status" style={{ textAlign: "center", fontSize: 15, color: "var(--d-text-secondary, #374151)" }}>Checking your sign-in…</div></Shell>;
  }

  if (screen === "session-error") {
    return (
      <Shell>
        <Alert text={error || UNAVAILABLE} />
        <button type="button" style={primary(true)} onClick={checkSession}>Try again</button>
      </Shell>
    );
  }

  if (screen === "email") {
    const ok = !!email.trim() && !busy;
    return (
      <Shell>
        {notice && <Alert text={notice} tone="info" />}
        {error && <Alert text={error} />}
        <form onSubmit={requestCode} noValidate>
          <label htmlFor="vol-email" style={label}>Email address</label>
          {/* A remembered address needs no typing: no autofocus, so the keyboard stays down and the button is one tap. */}
          <input id="vol-email" type="email" inputMode="email" autoComplete="email" autoFocus={!remembered} value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" style={{ ...input, marginBottom: 8 }} />
          <div style={{ fontSize: 13, color: "var(--d-text-secondary, #4b5563)", marginBottom: 18 }}>Use the email address you volunteer with. We'll email you a sign-in code.</div>
          <button type="submit" disabled={!ok} style={primary(ok)}>{busy ? "Sending…" : "Email me a code"}</button>
        </form>
        {remembered && (
          <div style={{ textAlign: "center", marginTop: 14 }}>
            <button type="button" style={linkButton} disabled={busy} onClick={notYou}>Not you? Use a different email</button>
          </div>
        )}
      </Shell>
    );
  }

  if (screen === "code") {
    const ok = /^\d{6}$/.test(code.trim()) && !busy;
    return (
      <Shell>
        {notice && <Alert text={notice} tone="info" />}
        {error && <Alert text={error} />}
        <form onSubmit={verifyCode} noValidate>
          <label htmlFor="vol-code" style={label}>6-digit code</label>
          <input id="vol-code" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456"
            style={{ ...input, fontSize: 24, letterSpacing: 6, textAlign: "center", marginBottom: 18 }} />
          <button type="submit" disabled={!ok} style={primary(ok)}>{busy ? "Checking…" : "Sign in"}</button>
        </form>
        <div style={{ fontSize: 13, color: "var(--d-text-secondary, #4b5563)", marginTop: 16, lineHeight: 1.5 }}>{NO_CODE_HELP}</div>
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 14, gap: 12, flexWrap: "wrap" }}>
          <button type="button" style={linkButton} disabled={busy} onClick={() => requestCode()}>Send a new code</button>
          <button type="button" style={linkButton} disabled={busy} onClick={() => { setScreen("email"); setError(""); setNotice(""); }}>Use a different email</button>
        </div>
      </Shell>
    );
  }

  // Portal
  const v = volunteer!;
  const statusMsg = accountStatusMessage(v.status);
  return (
    <Shell>
      <div style={{ fontSize: 20, fontWeight: 900, color: "var(--d-success-fg, #14532d)", marginBottom: 4 }}>Hi, {v.first_name}!</div>
      <div style={{ fontSize: 13, color: "var(--d-text-secondary, #4b5563)", marginBottom: 16 }}>Signed in as {v.email}</div>
      {error && <Alert text={error} />}
      {statusMsg && <Alert text={statusMsg} />}
      {showsHours(v.status) && (
        <>
          {v.volunteer_since && <div style={{ fontSize: 14, marginBottom: 8 }}>Volunteering since {v.volunteer_since}</div>}
          <HoursPanel canClockIn={canClockIn} />
          <div style={{ fontSize: 12, color: "var(--d-text-secondary, #4b5563)", marginBottom: 16, lineHeight: 1.45 }}>
            Hours from the front-desk kiosk are recorded separately and don&apos;t appear here yet.
          </div>
        </>
      )}
      {!statusMsg && (
        <>
          {announcementsError && <Alert text="Announcements couldn't be loaded. Please check again later." />}
          {announcements && (
            <div style={{ background: "var(--d-warning-bg, #fefce8)", border: "1px solid var(--d-warning-edge, #fde047)", borderRadius: 10, padding: "10px 12px", marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "var(--d-warning-fg, #854d0e)", marginBottom: 4 }}>📢 Announcements</div>
              <div style={{ fontSize: 14, whiteSpace: "pre-wrap", color: "var(--d-warning-fg, #422006)" }}>{announcements}</div>
            </div>
          )}
        </>
      )}
      {/* Clock in / clock out (in HoursPanel) are the primary actions. Signing out of a 30-day
          session on your own phone is rare and costs an emailed code, so it is a small link. */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 8, paddingTop: 14, borderTop: "1px solid var(--d-border, #e5e7eb)" }}>
        <button type="button" style={smallLink} disabled={busy} onClick={signOut}>{busy ? "Signing out…" : "Sign out"}</button>
        <button type="button" style={smallLink} disabled={busy} onClick={signOutEverywhere}>Lost your phone? Sign out everywhere</button>
      </div>
    </Shell>
  );
}
