"use client";
import { useCallback, useEffect, useState } from "react";
import type { Animal } from "@/lib/types";
import { EUTH_REASONS } from "@/lib/constants";
import { getCurrentUser } from "@/lib/auth";
import { canCorrectRecords } from "@/lib/permissions";
import { errorMessage } from "@/lib/utils";
import { BODY_DISPOSITIONS, DEATH_CAUSES, DEATH_LOCATIONS, deathTimeLabel } from "@/lib/deathRecord";
import { correctAnimalRecord, correctionChanges, fetchRecordCorrections, type RecordCorrection } from "@/lib/recordCorrections";

const show = (v: unknown): string =>
  v === null || v === undefined || v === "" ? "(blank)" : typeof v === "object" ? JSON.stringify(v) : String(v);

// The recorded death, plus the correction history of any protected field.
export default function DeathRecordPanel({ animal, onCorrected }: { animal: Animal; onCorrected: (a: Animal) => void }) {
  const [history, setHistory] = useState<RecordCorrection[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [editing, setEditing] = useState(false);
  const hasDeath = animal.status === "Died in Care" || !!animal.death_recorded_at;

  const load = useCallback(() => {
    fetchRecordCorrections(animal.id)
      .then((h) => { setHistory(h); setHistoryError(""); })
      .catch((e) => setHistoryError(errorMessage(e)));
  }, [animal.id]);
  useEffect(() => { load(); }, [load]);

  if (!hasDeath && history.length === 0) return null;

  const rows: [string, string][] = [
    ["Date", animal.death_date || "Not recorded"],
    ["Time", deathTimeLabel(animal)],
    ["Cause", `${animal.cause_of_death || "Not recorded"}${animal.cause_of_death_other ? ` (${animal.cause_of_death_other})` : ""}`],
    ["Location", animal.death_location || "Not recorded"],
    ["Attending staff", animal.death_attending_staff || "Not recorded"],
    ["Veterinarian", animal.death_vet_contacted == null ? "Not recorded" : animal.death_vet_contacted ? animal.death_vet_name || "Contacted" : "Not contacted"],
    ["Disposition", animal.body_disposition || "Not recorded"],
    ["Recorded by", `${animal.death_recorded_by || "Not recorded"}${animal.death_recorded_at ? `, ${new Date(animal.death_recorded_at).toLocaleString("en-US")}` : ""}`],
  ];

  return (
    <div style={{ background: "#1f2937", border: "1px solid var(--d-border, #374151)", borderRadius: 8, padding: "12px 16px", marginBottom: 14, fontSize: 13, color: "#fff" }}>
      {hasDeath && (
        <>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <strong style={{ flex: 1 }}>✝ {animal.status === "Died in Care" ? "This animal died in care" : "Death record"}</strong>
            {canCorrectRecords(getCurrentUser()) && (
              <button className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>Correct record…</button>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "4px 16px", marginTop: 8 }}>
            {rows.map(([l, v]) => <div key={l}><span style={{ opacity: 0.7 }}>{l}:</span> {v}</div>)}
          </div>
          {animal.death_notes && <div style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>{animal.death_notes}</div>}
        </>
      )}
      {historyError && <div role="alert" style={{ marginTop: 8, color: "#fca5a5" }}>Correction history could not be loaded: {historyError}</div>}
      {history.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: "pointer" }}>Correction history ({history.length})</summary>
          {history.map((h) => (
            <div key={h.id} style={{ borderTop: "1px solid var(--d-border, #4b5563)", marginTop: 6, paddingTop: 6 }}>
              <div>{new Date(h.corrected_at).toLocaleString("en-US")} by <strong>{h.corrected_by_name}</strong></div>
              <div>Reason: {h.reason}</div>
              {Object.keys(h.original_values).map((k) => (
                <div key={k} style={{ opacity: 0.85 }}>{k}: was <strong>{show(h.original_values[k])}</strong>, changed to {show(h.new_values[k])}</div>
              ))}
            </div>
          ))}
        </details>
      )}
      {editing && (
        <CorrectionModal
          animal={animal}
          onClose={() => setEditing(false)}
          onSaved={(a) => { setEditing(false); onCorrected(a); load(); }}
        />
      )}
    </div>
  );
}

type Form = Record<string, string | boolean>;

function formOf(a: Animal): Form {
  return {
    death_date: a.death_date || "", death_time: (a.death_time || "").slice(0, 5), death_time_unknown: !!a.death_time_unknown,
    cause_of_death: a.cause_of_death || "", cause_of_death_other: a.cause_of_death_other || "",
    death_location: a.death_location || "", death_notes: a.death_notes || "", body_disposition: a.body_disposition || "",
    death_attending_staff: a.death_attending_staff || "", death_recorded_by: a.death_recorded_by || "",
    death_vet_contacted: a.death_vet_contacted == null ? "" : a.death_vet_contacted ? "yes" : "no",
    death_vet_name: a.death_vet_name || "", status: a.status,
  };
}

function CorrectionModal({ animal, onSaved, onClose }: { animal: Animal; onSaved: (a: Animal) => void; onClose: () => void }) {
  const [before] = useState(() => formOf(animal));
  const [f, setF] = useState<Form>(before);
  const [euthReason, setEuthReason] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const toEuth = f.status === "Euthanized" && animal.status !== "Euthanized";
  const recordedInError = f.status !== "Died in Care" && f.status !== "Euthanized";

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const changes = correctionChanges(before, f);
      if (toEuth) changes.euthanasia_reason = euthReason;
      onSaved(await correctAnimalRecord(animal.id, changes, reason));
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const text = (k: string, label: string, type = "text", disabled = false) => (
    <div className="form-group"><label className="form-label">{label}</label>
      <input className="form-input" type={type} value={f[k] as string} disabled={disabled} onChange={(e) => set(k, e.target.value)} /></div>
  );
  const select = (k: string, label: string, options: string[]) => (
    <div className="form-group"><label className="form-label">{label}</label>
      <select className="form-select" value={f[k] as string} onChange={(e) => set(k, e.target.value)}>
        {(options.includes(f[k] as string) ? options : [f[k] as string, ...options]).map((o) => <option key={o}>{o}</option>)}
      </select></div>
  );

  return (
    <div className="modal-overlay" style={{ color: "var(--text-primary)" }}>
      <div className="modal modal-lg" style={{ maxWidth: 640, maxHeight: "90vh", overflow: "auto" }}>
        <div className="modal-header"><span className="modal-title">Correct death record — {animal.name} ({animal.id})</span></div>
        <div className="modal-body">
          <div style={{ background: "var(--d-warning-bg, #fef3c7)", border: "1px solid var(--d-warning-edge, #f59e0b)", borderRadius: 8, padding: "10px 14px", marginBottom: 14, fontSize: 13, color: "var(--d-orange-fg, #78350f)", fontWeight: 600 }}>
            Corrections are logged permanently. The original values, your name, the time and your reason are kept and shown on this record.
          </div>
          <div className="grid-2">
            {text("death_date", "Date of death", "date")}
            <div className="form-group"><label className="form-label">Time of death</label>
              <input className="form-input" type="time" value={f.death_time as string} disabled={!!f.death_time_unknown} onChange={(e) => set("death_time", e.target.value)} />
              <label style={{ display: "flex", gap: 6, fontSize: 12, marginTop: 4 }}>
                <input type="checkbox" checked={!!f.death_time_unknown} onChange={(e) => { const on = e.target.checked; setF((p) => ({ ...p, death_time_unknown: on, death_time: on ? "" : p.death_time })); }} />
                Unknown / found deceased
              </label></div>
            {select("cause_of_death", "Cause", DEATH_CAUSES)}
            {f.cause_of_death === "Other" && text("cause_of_death_other", "Explain cause")}
            {select("death_location", "Location", DEATH_LOCATIONS)}
            {select("body_disposition", "Disposition", BODY_DISPOSITIONS)}
            {text("death_attending_staff", "Attending staff")}
            {text("death_recorded_by", "Recorded by")}
            <div className="form-group"><label className="form-label">Vet contacted</label>
              <select className="form-select" value={f.death_vet_contacted as string} onChange={(e) => set("death_vet_contacted", e.target.value)}>
                <option value="">Not recorded</option><option value="yes">Yes</option><option value="no">No</option>
              </select></div>
            {f.death_vet_contacted === "yes" && text("death_vet_name", "Vet name")}
            {animal.status === "Died in Care" && (
              <div className="form-group"><label className="form-label">Status</label>
                <select className="form-select" value={f.status as string} onChange={(e) => set("status", e.target.value)}>
                  {["Died in Care", "Euthanized", "Available", "Foster", "Medical Hold", "Quarantine", "Hold", "Pending", "Adopted", "Transferred", "Redeemed"].map((s) => <option key={s}>{s}</option>)}
                </select></div>
            )}
            {toEuth && (
              <div className="form-group"><label className="form-label">Euthanasia reason *</label>
                <select className="form-select" value={euthReason} onChange={(e) => setEuthReason(e.target.value)}>
                  <option value="">— Select —</option>{EUTH_REASONS.map((r) => <option key={r}>{r}</option>)}
                </select></div>
            )}
          </div>
          {recordedInError && (
            <div style={{ color: "var(--d-danger-fg, #b91c1c)", fontWeight: 700, fontSize: 13, marginBottom: 8 }}>
              This means the death was recorded in error. The death details will be cleared from the record and kept in the history.
            </div>
          )}
          <div className="form-group"><label className="form-label">Notes</label>
            <textarea className="form-textarea" rows={3} value={f.death_notes as string} onChange={(e) => set("death_notes", e.target.value)} /></div>
          <div className="form-group"><label className="form-label">Reason for correction *</label>
            <textarea className="form-textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="At least 10 characters" /></div>
          {error && <div role="alert" style={{ color: "var(--d-danger-fg, #dc2626)", fontWeight: 700, fontSize: 13 }}>NOT saved: {error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={saving || reason.trim().length < 10 || (toEuth && !euthReason)}>{saving ? "Saving…" : "Save logged correction"}</button>
        </div>
      </div>
    </div>
  );
}
