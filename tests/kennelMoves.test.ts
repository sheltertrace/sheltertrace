import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ moveError: null as null | { code?: string; message: string }, readError: null as null | { message: string }, moves: [] as Record<string, unknown>[], other: [] as string[], calls: [] as string[] }));
vi.mock("../lib/supabase", () => {
  const ANIMAL = { id: "a", name: "Rex", status: "Adopted", kennel: "B-1" };
  const table = (name: string) => {
    const q: Row = {};
    let op = "select";
    const result = () => {
      if (name === "kennel_move_history") return { data: [], error: db.readError };
      if (name === "animals") return { data: op === "update" ? { ...ANIMAL, kennel: null, status: "Available" } : ANIMAL, error: null };
      return { data: op === "insert" ? { id: "h1" } : [], error: null };
    };
    for (const m of ["select", "eq", "order", "limit", "single"]) q[m] = () => q;
    q.update = () => { op = "update"; db.calls.push(`${name}:update`); return q; };
    q.insert = (row: Row) => {
      op = "insert";
      db.calls.push(`${name}:insert`);
      if (name === "kennel_move_history") {
        if (!db.moveError) db.moves.push(row);
        return Promise.resolve({ error: db.moveError });
      }
      return q;
    };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok);
    return q;
  };
  return { supabase: { from: table } };
});
import { fetchAllKennelMoves, fetchKennelMoves, logKennelMove, logKennelMoveOrKeep, submitReturnIntake } from "../lib/data";
import { getUnsaved, getUnsavedNotes, removeUnsaved, unsavedId, type UnsavedMove } from "../lib/unsavedNotes";

const move = { animal_id: "a", from_kennel: "B-1", to_kennel: "B-2", moved_by: "K" };
const rex = { id: "a", name: "Rex", kennel: "B-1" };
const intake = () => submitReturnIntake({ animalId: "a", intake_date: "2026-11-30", intake_officer: "Olly O", intake_officer_id: "O1" } as Parameters<typeof submitReturnIntake>[0]);
// The text of one handler, up to the next blank-line-separated declaration.
const body = (file: string, start: string) => {
  const s = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const i = s.indexOf(start);
  expect(i, start).toBeGreaterThan(-1);
  return s.slice(i, s.indexOf("\n\n  const ", i + start.length));
};

beforeEach(() => {
  Object.assign(db, { moveError: null, readError: null, moves: [], calls: [] });
  getUnsaved().forEach((u) => removeUnsaved(unsavedId(u)));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("writing kennel history", () => {
  it("writes the row", async () => {
    await logKennelMove(move);
    expect(db.moves).toEqual([move]);
  });
  it("throws when the row is not written", async () => {
    db.moveError = { message: "permission denied" };
    await expect(logKennelMove(move)).rejects.toEqual(db.moveError);
  });
  it("a retried row that already landed counts as saved", async () => {
    db.moveError = { code: "23505", message: "duplicate key" };
    await expect(logKennelMove({ ...move, id: "x" })).resolves.toBeUndefined();
  });
});

describe("kennel changes inside a workflow", () => {
  it("records origin, destination and reason", async () => {
    await logKennelMoveOrKeep(rex, null, "Adoption");
    expect(db.moves[0]).toMatchObject({ animal_id: "a", from_kennel: "B-1", to_kennel: "Unassigned", reason: "Adoption" });
  });
  it.each([[rex, "B-1"], [{ id: "a", kennel: null }, ""], [{ id: "a" }, null]])("logs nothing when the kennel did not change", async (a, to) => {
    await logKennelMoveOrKeep(a, to, "x");
    expect(db.calls).toEqual([]);
  });
  it("never throws; a failed row is kept, and a later retry keeps the time of the move", async () => {
    db.moveError = { message: "timeout" };
    await expect(logKennelMoveOrKeep(rex, "Q-1", "Adoption return")).resolves.toBeUndefined();
    const [u] = getUnsaved() as UnsavedMove[];
    expect(u).toMatchObject({ error: "timeout", move: { from_kennel: "B-1", to_kennel: "Q-1", reason: "Adoption return" } });
    expect(getUnsavedNotes()).toEqual([]);
    db.moveError = null;
    await logKennelMove(u.move);
    expect(db.moves[0]).toEqual(u.move);
    expect(db.moves[0].moved_at).toBeTruthy();
  });
  it("a return intake logs the kennel it left, after the save, under the intake officer", async () => {
    await intake();
    expect(db.moves[0]).toMatchObject({ from_kennel: "B-1", to_kennel: "Unassigned", reason: "Return intake", moved_by: "Olly O", moved_by_id: "O1" });
    expect(db.calls.indexOf("kennel_move_history:insert")).toBeGreaterThan(db.calls.indexOf("animals:update"));
  });
  it("a return intake still succeeds if only its kennel history fails", async () => {
    db.moveError = { message: "timeout" };
    await expect(intake()).resolves.toBeTruthy();
    expect(getUnsaved()).toHaveLength(1);
  });
});

describe("reading kennel history", () => {
  it("a failed read throws instead of looking like no history", async () => {
    db.readError = { message: "timeout" };
    await expect(fetchKennelMoves("a")).rejects.toEqual(db.readError);
    await expect(fetchAllKennelMoves()).rejects.toEqual(db.readError);
  });
  it("the animal page shows the failure", () => {
    expect(body("components/animals/AnimalDetail.tsx", "const loadKennelMoves")).toContain("setKennelMovesError(errorMessage(e))");
    expect(readFileSync("components/animals/AnimalDetail.tsx", "utf8")).toContain("{kennelMovesError && (");
  });
});

describe("every place that changes a kennel", () => {
  const after = (b: string, log: string) => expect(b.indexOf(log)).toBeGreaterThan(b.indexOf("await updateAnimal("));
  it("floorplan", () => {
    const b = body("app/kennels/page.tsx", "const handleMoveAnimal = async");
    after(b, "await logKennelMove(");
    expect(b.slice(b.indexOf("await logKennelMove("))).toContain("setActionError(");
  });
  it("animal page", () => {
    const save = body("components/animals/AnimalDetail.tsx", "const save = useCallback(async (");
    after(save, "await recordKennelMove(");
    const rec = body("components/animals/AnimalDetail.tsx", "const recordKennelMove = useCallback(");
    expect(rec).toContain("setSaveError(");
    expect(rec).toContain("animal.kennel]"); // a stale closure would log the wrong origin
    expect(save).toMatch(/onUpdate, recordKennelMove\]/);
  });
  it("adoption and adoption return", () => {
    after(body("components/animals/AdoptionFromDetailModal.tsx", "const handleProcess = async"), 'await logKennelMoveOrKeep(animal, null, "Adoption")');
    const r = readFileSync("components/animals/ReturnAnimalModal.tsx", "utf8");
    after(r, 'await logKennelMoveOrKeep(animal, kennel, "Adoption return")');
  });
});
