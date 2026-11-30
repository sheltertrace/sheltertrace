// Animal notes that failed to save after the record they belong to was already
// created or changed. Those workflows must not fail (a retry would create a
// second animal or intake), so the note is kept here until someone retries it.
// localStorage, like the field intake queue, so it survives a closed tab.

export interface AnimalNoteRow {
  id: string; // client-generated, so retrying an insert that did land is harmless
  animal_id: string;
  text: string;
  type: string;
  popup: boolean;
  created_by: string;
  date: string;
  time: string;
}

export interface UnsavedNote { note: AnimalNoteRow; error: string }

const KEY = "unsaved_animal_notes_v1";
const listeners = new Set<() => void>();
let memory: UnsavedNote[] = [];

export function getUnsavedNotes(): UnsavedNote[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) memory = JSON.parse(raw) as UnsavedNote[];
  } catch { /* storage unavailable: memory still has this session's notes */ }
  return memory;
}

function write(items: UnsavedNote[]): void {
  memory = items;
  try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* kept in memory */ }
  listeners.forEach((l) => l());
}

export function keepUnsavedNote(note: AnimalNoteRow, error: string): void {
  write([...getUnsavedNotes().filter((u) => u.note.id !== note.id), { note, error }]);
}

export function removeUnsavedNote(id: string): void {
  write(getUnsavedNotes().filter((u) => u.note.id !== id));
}

export function onUnsavedNotesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
