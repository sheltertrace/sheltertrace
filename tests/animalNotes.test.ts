import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const db = vi.hoisted(() => ({ insertError: null as null | { code: string; message: string }, rows: [] as Record<string, unknown>[] }));
vi.mock("../lib/supabase", () => ({
  supabase: {
    from: () => ({
      insert: async (row: Record<string, unknown>) => { if (!db.insertError) db.rows.push(row); return { error: db.insertError }; },
      update: () => ({ eq: () => ({ select: () => ({ single: async () => ({ error: { code: "PGRST116", message: "0 rows" } }) }) }) }),
      select: () => ({ eq: () => ({ order: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) }) }),
    }),
  },
}));
import { addAnimalNote, addAnimalNoteOrKeep, fetchAnimalNotes, saveAnimalNoteRow, toggleAnimalNotePopup } from "../lib/data";
import { getUnsavedNotes, removeUnsavedNote } from "../lib/unsavedNotes";

const MISSING = { code: "PGRST204", message: "Could not find the 'created_by' column" };
beforeEach(() => {
  db.insertError = null;
  db.rows = [];
  getUnsavedNotes().forEach((u) => removeUnsavedNote(u.note.id));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("animal note failures are never silent", () => {
  it("returns the saved row, with the id the database holds", async () => {
    const n = await addAnimalNote("26-01-001", "hello", "General", true);
    expect(db.rows).toEqual([n]);
  });
  it("addAnimalNote throws when the insert fails", async () => {
    db.insertError = MISSING;
    await expect(addAnimalNote("a", "t", "General")).rejects.toEqual(MISSING);
  });
  it("a workflow note does not throw, and is kept intact for retry", async () => {
    db.insertError = MISSING;
    await expect(addAnimalNoteOrKeep("a", "bites", "Intake", true)).resolves.toBeUndefined();
    const [u] = getUnsavedNotes();
    expect(u).toMatchObject({ error: MISSING.message, note: { animal_id: "a", text: "bites", popup: true } });
    db.insertError = null;
    await saveAnimalNoteRow(u.note);
    expect(db.rows).toEqual([u.note]);
  });
  it("retrying a note that already landed counts as saved", async () => {
    db.insertError = { code: "23505", message: "duplicate key" };
    await expect(addAnimalNote("a", "t", "General")).resolves.toBeTruthy();
  });
  it("a saved workflow note leaves nothing in the banner", async () => {
    await addAnimalNoteOrKeep("a", "t", "Intake");
    expect(getUnsavedNotes()).toEqual([]);
  });
  it("a popup toggle that matches no row throws", async () => {
    await expect(toggleAnimalNotePopup("gone", true)).rejects.toMatchObject({ code: "PGRST116" });
  });
  it("a failed load throws instead of looking like no alerts", async () => {
    await expect(fetchAnimalNotes("a")).rejects.toMatchObject({ code: "57014" });
  });
  it.each(["lib/fieldIntake.ts", "components/animals/IntakeWizard.tsx", "components/animals/ReturnAnimalModal.tsx"])(
    "%s cannot be failed, and so repeated, by its note", (f) => {
      expect(readFileSync(f, "utf8")).not.toMatch(/addAnimalNote\(/);
    });
});
