"use client";
import { hasRole } from "@/lib/roles";
import { useEffect, useState } from "react";
import { logKennelMove, saveNoteRow } from "@/lib/data";
import { getUnsaved, keepUnsavedMove, keepUnsavedNote, onUnsavedNotesChange, removeUnsaved, unsavedId, type Unsaved } from "@/lib/unsavedNotes";
import { errorMessage } from "@/lib/utils";

// Mounted once for signed-in staff, outside every page, so a note that failed
// to save stays visible after the wizard or modal that wrote it has closed.
export default function UnsavedNotesBanner({ role }: { role?: string }) {
  const [items, setItems] = useState<Unsaved[]>([]);
  const [busy, setBusy] = useState("");
  const [discarding, setDiscarding] = useState("");

  useEffect(() => {
    const refresh = () => setItems([...getUnsaved()]);
    refresh();
    return onUnsavedNotesChange(refresh);
  }, []);

  if (items.length === 0 || hasRole({ role }, "Volunteer")) return null;

  const retry = async (u: Unsaved) => {
    setBusy(unsavedId(u));
    try {
      if ("note" in u) await saveNoteRow(u.note);
      else await logKennelMove(u.move);
      removeUnsaved(unsavedId(u));
    } catch (e) {
      if ("note" in u) keepUnsavedNote(u.note, errorMessage(e));
      else keepUnsavedMove(u.move, errorMessage(e));
    } finally { setBusy(""); }
  };

  return (
    <div role="alert" style={{ position: "fixed", left: 12, right: 12, bottom: 12, zIndex: 10000, maxWidth: 560, maxHeight: "50vh", overflow: "auto", margin: "0 auto", background: "var(--d-danger-bg, #fef2f2)", border: "2px solid var(--d-danger-edge, #dc2626)", borderRadius: 10, padding: "12px 16px", color: "var(--d-danger-fg, #7f1d1d)", fontSize: 13 }}>
      <strong>{items.length === 1 ? "1 record was NOT saved" : `${items.length} records were NOT saved`}</strong>
      {items.map((u) => (
        <div key={unsavedId(u)} style={{ borderTop: "1px solid var(--d-danger-edge, #fca5a5)", marginTop: 8, paddingTop: 8 }}>
          {"note" in u ? (
            <>
              <div style={{ fontWeight: 700 }}>{u.note.person_id ? `Person ${u.note.person_id}` : `Animal ${u.note.animal_id}`}{u.note.popup ? " (popup alert)" : ""}</div>
              <div style={{ whiteSpace: "pre-wrap" }}>{u.note.text}</div>
            </>
          ) : (
            <>
              <div style={{ fontWeight: 700 }}>Animal {u.move.animal_id}: kennel history</div>
              <div>The change itself was saved. Missing from the history: {u.move.from_kennel} to {u.move.to_kennel}, {new Date(u.move.moved_at).toLocaleString("en-US")}.</div>
            </>
          )}
          <div style={{ fontSize: 11, margin: "4px 0" }}>{u.error}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => retry(u)}>{busy === unsavedId(u) ? "Saving…" : "Retry save"}</button>
            {discarding === unsavedId(u) ? (
              <>
                <button className="btn btn-danger btn-sm" disabled={!!busy} onClick={() => removeUnsaved(unsavedId(u))}>Permanently discard</button>
                <button className="btn btn-secondary btn-sm" onClick={() => setDiscarding("")}>Keep</button>
              </>
            ) : (
              <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => setDiscarding(unsavedId(u))}>Discard…</button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
