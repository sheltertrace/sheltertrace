"use client";
import { hasRole } from "@/lib/roles";
import { useEffect, useState } from "react";
import { saveNoteRow } from "@/lib/data";
import { getUnsavedNotes, keepUnsavedNote, onUnsavedNotesChange, removeUnsavedNote, type UnsavedNote } from "@/lib/unsavedNotes";
import { errorMessage } from "@/lib/utils";

// Mounted once for signed-in staff, outside every page, so a note that failed
// to save stays visible after the wizard or modal that wrote it has closed.
export default function UnsavedNotesBanner({ role }: { role?: string }) {
  const [items, setItems] = useState<UnsavedNote[]>([]);
  const [busy, setBusy] = useState("");
  const [discarding, setDiscarding] = useState("");

  useEffect(() => {
    const refresh = () => setItems([...getUnsavedNotes()]);
    refresh();
    return onUnsavedNotesChange(refresh);
  }, []);

  if (items.length === 0 || hasRole({ role }, "Volunteer")) return null;

  const retry = async (u: UnsavedNote) => {
    setBusy(u.note.id);
    try {
      await saveNoteRow(u.note);
      removeUnsavedNote(u.note.id);
    } catch (e) {
      keepUnsavedNote(u.note, errorMessage(e));
    } finally { setBusy(""); }
  };

  return (
    <div role="alert" style={{ position: "fixed", left: 12, right: 12, bottom: 12, zIndex: 10000, maxWidth: 560, maxHeight: "50vh", overflow: "auto", margin: "0 auto", background: "#fef2f2", border: "2px solid #dc2626", borderRadius: 10, padding: "12px 16px", color: "#7f1d1d", fontSize: 13 }}>
      <strong>{items.length === 1 ? "A note was NOT saved" : `${items.length} notes were NOT saved`}</strong>
      {items.map((u) => (
        <div key={u.note.id} style={{ borderTop: "1px solid #fca5a5", marginTop: 8, paddingTop: 8 }}>
          <div style={{ fontWeight: 700 }}>{u.note.person_id ? `Person ${u.note.person_id}` : `Animal ${u.note.animal_id}`}{u.note.popup ? " (popup alert)" : ""}</div>
          <div style={{ whiteSpace: "pre-wrap" }}>{u.note.text}</div>
          <div style={{ fontSize: 11, margin: "4px 0" }}>{u.error}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => retry(u)}>{busy === u.note.id ? "Saving…" : "Retry save"}</button>
            {discarding === u.note.id ? (
              <>
                <button className="btn btn-danger btn-sm" disabled={!!busy} onClick={() => removeUnsavedNote(u.note.id)}>Permanently discard</button>
                <button className="btn btn-secondary btn-sm" onClick={() => setDiscarding("")}>Keep</button>
              </>
            ) : (
              <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => setDiscarding(u.note.id)}>Discard…</button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
