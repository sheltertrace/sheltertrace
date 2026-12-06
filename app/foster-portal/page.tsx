"use client";
// The foster portal is closed. It signed foster parents in with a PID and last
// name and kept that "session" in localStorage, which anyone could forge to
// open any foster parent's records. There is no sign-in on this page and no
// data access of any kind. A replacement would use the emailed-code sign-in
// that /volunteer uses (see the volunteer API routes).
import { useEffect } from "react";
import { AGENCY_NAME, AGENCY_PHONE, AGENCY_EMAIL } from "@/lib/shelterInfo";

export default function FosterPortalClosed() {
  // A session saved by the old portal would mean nothing now; remove it.
  useEffect(() => {
    try { localStorage.removeItem("foster_portal_session"); } catch { /* storage unavailable: nothing stored to remove */ }
  }, []);

  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, background: "var(--d-surface-alt, #f8fafc)", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 440, background: "var(--d-surface, #fff)", borderRadius: 16, padding: "28px 24px", boxShadow: "0 4px 24px rgba(0,0,0,0.08)", color: "var(--d-text, #0f172a)" }}>
        <h1 style={{ fontSize: 22, fontWeight: 900, margin: "0 0 4px", color: "var(--d-heading, #0f172a)" }}>Foster Portal</h1>
        <div style={{ fontSize: 14, color: "var(--d-text-secondary, #475569)", marginBottom: 18 }}>{AGENCY_NAME}</div>
        <p style={{ fontSize: 15, lineHeight: 1.55, margin: "0 0 14px" }}>
          The online foster portal is closed while we move it to a more secure sign-in.
        </p>
        <p style={{ fontSize: 15, lineHeight: 1.55, margin: 0 }}>
          To send an update on your foster animal, report a concern, or request supplies, please contact us:
        </p>
        <div style={{ marginTop: 14, fontSize: 15, lineHeight: 1.8 }}>
          <div>Phone: <a href={`tel:${AGENCY_PHONE.replace(/[^\d+]/g, "")}`} style={{ color: "var(--d-teal-fg, #0d9488)", fontWeight: 700 }}>{AGENCY_PHONE}</a></div>
          <div>Email: <a href={`mailto:${AGENCY_EMAIL}`} style={{ color: "var(--d-teal-fg, #0d9488)", fontWeight: 700 }}>{AGENCY_EMAIL}</a></div>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.5, margin: "16px 0 0", color: "var(--d-text-secondary, #475569)" }}>
          If your foster animal needs urgent medical care, call us right away.
        </p>
      </div>
    </div>
  );
}
