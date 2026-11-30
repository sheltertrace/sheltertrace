import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

const db = vi.hoisted(() => ({ error: null as null | { message: string }, rows: [] as unknown[] }));
vi.mock("../lib/supabase", () => ({
  supabase: { from: () => ({ insert: async (r: unknown) => { if (!db.error) db.rows.push(r); return { error: db.error }; } }) },
}));
import { logKennelMove } from "../lib/data";

const move = { animal_id: "a", from_kennel: "B-1", to_kennel: "B-2", moved_by: "K" };
// The text of one handler, up to the next blank-line-separated declaration.
const body = (file: string, start: string) => {
  const s = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const i = s.indexOf(start);
  expect(i, start).toBeGreaterThan(-1);
  return s.slice(i, s.indexOf("\n\n  const ", i + start.length));
};

describe("kennel move history", () => {
  it("writes the row", async () => {
    await logKennelMove(move);
    expect(db.rows).toEqual([move]);
  });
  it("throws when the row is not written", async () => {
    db.error = { message: "permission denied" };
    await expect(logKennelMove(move)).rejects.toEqual(db.error);
  });
  it("floorplan moves are logged, only after the save, and a failure is shown", () => {
    const b = body("app/kennels/page.tsx", "const handleMoveAnimal = async");
    expect(b.indexOf("await logKennelMove(")).toBeGreaterThan(b.indexOf("await updateAnimal("));
    expect(b.slice(b.indexOf("await logKennelMove("))).toContain("setActionError(");
  });
  it("animal page moves are logged only after the save, and a failure is shown", () => {
    const save = body("components/animals/AnimalDetail.tsx", "const save = useCallback(async (");
    expect(save.indexOf("await recordKennelMove(")).toBeGreaterThan(save.indexOf("await updateAnimal("));
    const rec = body("components/animals/AnimalDetail.tsx", "const recordKennelMove = useCallback(");
    expect(rec).toContain("setSaveError(");
    expect(rec).toContain("animal.kennel]"); // a stale closure would log the wrong origin
    expect(save).toMatch(/onUpdate, recordKennelMove\]/);
  });
});
