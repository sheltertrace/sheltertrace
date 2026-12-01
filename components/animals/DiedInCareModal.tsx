"use client";
import { useState } from "react";
import DateInput from "@/components/ui/DateInput";
import StaffSelect from "@/components/ui/StaffSelect";
import { getCurrentUser, getCurrentUserName } from "@/lib/auth";
import { errorMessage, localDate } from "@/lib/utils";
import { BODY_DISPOSITIONS, DEATH_CAUSES, DEATH_LOCATIONS, validateDeath, type DiedInCareData } from "@/lib/deathRecord";

interface Props {
  animalName: string;
  /** Must reject if the record was not saved: the form stays open and shows why. */
  onSave: (data: DiedInCareData) => Promise<void>;
  onClose: () => void;
}

function F({ label, children, required }: { label: string; children: React.ReactNode; required?: boolean }) {
  return (
    <div className="form-group">
      <label className="form-label">{label}{required && <span style={{ color: "var(--d-danger-fg, #dc2626)" }}> *</span>}</label>
      {children}
    </div>
  );
}

export default function DiedInCareModal({ animalName, onSave, onClose }: Props) {
  const [data, setData] = useState<DiedInCareData>({
    death_date: localDate(),
    death_time: "",   // never pre-filled: an untouched clock is not a time of death
    death_time_unknown: false,
    cause_of_death: "",
    cause_of_death_other: "",
    death_location: "",
    death_notes: "",
    body_disposition: "",
    death_attending_staff: getCurrentUser() ? getCurrentUserName() : "",
    vet_contacted: "",
    vet_name: "",
  });
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const handleSave = async () => {
    if (saving) return;
    const errs = validateDeath(data, localDate());
    setErrors(errs);
    if (errs.length > 0) return;
    setSaving(true);
    try {
      await onSave(data);
    } catch (e) {
      setErrors([`NOT saved, and the status was not changed: ${errorMessage(e)}`]);
      setSaving(false);
    }
  };

  const handleClose = () => {
    if (data.death_notes.trim().length > 0 || data.cause_of_death) {
      if (!confirm("Are you sure? The status will not be changed if you cancel.")) return;
    }
    onClose();
  };

  const set = <K extends keyof DiedInCareData>(key: K, val: DiedInCareData[K]) => setData((d) => ({ ...d, [key]: val }));

  return (
    <div className="modal-overlay">
      <div className="modal modal-lg" style={{ maxWidth: 640, maxHeight: "90vh", overflow: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header" style={{ background: "#1f2937", color: "#fff" }}>
          <span className="modal-title" style={{ color: "#fff" }}>✝ Record Cause of Death — {animalName}</span>
          <button className="btn btn-ghost btn-sm" style={{ color: "#fff" }} onClick={handleClose} disabled={saving}>✕</button>
        </div>

        <div className="modal-body">
          <div style={{ background: "var(--d-danger-bg, #fef2f2)", border: "1px solid var(--d-danger-edge, #fca5a5)", borderRadius: 8, padding: "10px 14px", marginBottom: 14, fontSize: 13, color: "var(--d-danger-fg, #dc2626)", fontWeight: 600 }}>
            Fields marked * are required. Once saved, this record can only be changed by an Administrator, and every correction is logged with the original values.
          </div>

          <div className="grid-2">
            <F label="Date of Death" required>
              <DateInput className="form-input" value={data.death_date} onChange={(e) => set("death_date", e.target.value)} />
            </F>
            <F label="Time of Death">
              <input className="form-input" type="time" value={data.death_time} disabled={data.death_time_unknown} onChange={(e) => set("death_time", e.target.value)} />
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 4, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={data.death_time_unknown}
                  onChange={(e) => { const on = e.target.checked; setData((d) => ({ ...d, death_time_unknown: on, death_time: on ? "" : d.death_time })); }}
                />
                Unknown / found deceased
              </label>
            </F>
            <F label="Cause of Death" required>
              <select className="form-select" value={data.cause_of_death} onChange={(e) => set("cause_of_death", e.target.value)}>
                <option value="">— Select —</option>
                {DEATH_CAUSES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </F>
            {data.cause_of_death === "Other" && (
              <F label="Explain Cause" required>
                <input className="form-input" value={data.cause_of_death_other} onChange={(e) => set("cause_of_death_other", e.target.value)} />
              </F>
            )}
            <F label="Location" required>
              <select className="form-select" value={data.death_location} onChange={(e) => set("death_location", e.target.value)}>
                <option value="">— Select —</option>
                {DEATH_LOCATIONS.map((l) => <option key={l}>{l}</option>)}
              </select>
            </F>
            <F label="Attending Staff" required>
              <StaffSelect value={data.death_attending_staff} onChange={(v) => set("death_attending_staff", v)} />
            </F>
            <F label="Body Disposition" required>
              <select className="form-select" value={data.body_disposition} onChange={(e) => set("body_disposition", e.target.value)}>
                <option value="">— Select —</option>
                {BODY_DISPOSITIONS.map((d) => <option key={d}>{d}</option>)}
              </select>
            </F>
          </div>

          <F label="Detailed Notes" required>
            <textarea
              className="form-textarea"
              rows={4}
              value={data.death_notes}
              onChange={(e) => set("death_notes", e.target.value)}
              placeholder="Describe the circumstances, symptoms observed, and any relevant medical history leading to the animal's death."
            />
            <div style={{ fontSize: 11, color: data.death_notes.trim().length >= 20 ? "var(--d-success-fg, #15803d)" : "var(--text-muted)", marginTop: 2 }}>
              {data.death_notes.trim().length} / 20 minimum characters
            </div>
          </F>

          <F label="Was a veterinarian contacted?" required>
            <div style={{ display: "flex", gap: 16 }}>
              {(["yes", "no"] as const).map((v) => (
                <label key={v} style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13 }}>
                  <input type="radio" name="death-vet-contacted" checked={data.vet_contacted === v} onChange={() => set("vet_contacted", v)} />
                  {v === "yes" ? "Yes" : "No"}
                </label>
              ))}
            </div>
          </F>
          {data.vet_contacted === "yes" && (
            <F label="Veterinarian Name" required>
              <input className="form-input" value={data.vet_name} onChange={(e) => set("vet_name", e.target.value)} placeholder="Dr. ..." />
            </F>
          )}

          {errors.length > 0 && (
            <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "1px solid var(--d-danger-edge, #fca5a5)", borderRadius: 8, padding: "10px 14px", marginTop: 12 }}>
              {errors.map((e, i) => <div key={i} style={{ fontSize: 12, color: "var(--d-danger-fg, #dc2626)", marginBottom: 2 }}>• {e}</div>)}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={handleClose} disabled={saving}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving} style={{ background: "#1f2937", borderColor: "var(--d-border, #1f2937)" }}>
            {saving ? "Saving…" : "✝ Save & Update Status"}
          </button>
        </div>
      </div>
    </div>
  );
}
