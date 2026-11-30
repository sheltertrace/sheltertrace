// Animal and person notes, and kennel history rows, that failed to save after the record they belong to was already
// created or changed. Those workflows must not fail (a retry would create a
// second animal or intake), so the note is kept here until someone retries it.
// localStorage, like the field intake queue, so it survives a closed tab.

// Exactly one of animal_id / person_id is set; it decides the table.
export interface NoteRow {
  id: string; // client-generated, so retrying an insert that did land is harmless
  animal_id?: string;
  person_id?: string;
  text: string;
  type: string;
  popup: boolean;
  created_by: string;
  date: string;
  time: string;
}

export interface KennelMoveRow {
  id: string;
  animal_id: string;
  animal_name?: string;
  from_kennel: string;
  to_kennel: string;
  moved_by: string;
  moved_by_id?: string;
  reason?: string;
  moved_at: string; // set here, so a late retry keeps the time of the move
}

export interface UnsavedNote { note: NoteRow; error: string }
export interface UnsavedMove { move: KennelMoveRow; error: string }
export type Unsaved = UnsavedNote | UnsavedMove;
export const unsavedId = (u: Unsaved): string => ("note" in u ? u.note.id : u.move.id);

const KEY = "unsaved_animal_notes_v1";
const listeners = new Set<() => void>();
let memory: Unsaved[] = [];

export function getUnsaved(): Unsaved[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) memory = JSON.parse(raw) as Unsaved[];
  } catch { /* storage unavailable: memory still has this session's notes */ }
  return memory;
}

function write(items: Unsaved[]): void {
  memory = items;
  try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* kept in memory */ }
  listeners.forEach((l) => l());
}

export function keepUnsavedNote(note: NoteRow, error: string): void {
  keep({ note, error });
}

export function keepUnsavedMove(move: KennelMoveRow, error: string): void {
  keep({ move, error });
}

function keep(item: Unsaved): void {
  write([...getUnsaved().filter((u) => unsavedId(u) !== unsavedId(item)), item]);
}

export function getUnsavedNotes(): UnsavedNote[] {
  return getUnsaved().filter((u): u is UnsavedNote => "note" in u);
}

export function removeUnsaved(id: string): void {
  write(getUnsaved().filter((u) => unsavedId(u) !== id));
}

export function onUnsavedNotesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
