import { describe, expect, it } from "vitest";
import { cellFit, LABEL_MAX_PX, LABEL_MIN_PX, textEm } from "@/lib/floorplanCells";
import { DEFAULT_SHELTER_CONFIG } from "@/lib/constants";

type Room = { name: string; type: string; w: number; h: number; labels?: string[]; layout?: string };
const kennelRooms = (DEFAULT_SHELTER_CONFIG as Room[]).filter((r) => r.type === "kennels" && r.labels);

describe("cellFit", () => {
  it("a roomy cell gets the full size", () => {
    const f = cellFit({ name: "Lobby", w: 210, h: 100, labels: ["L-1"] });
    expect(f.labelPx).toBe(LABEL_MAX_PX);
  });

  it("works out the cell box from the room box the way the page lays it out", () => {
    // Cat Kennels: 130x380, two columns, 12 kennels -> 6 rows.
    const f = cellFit({ name: "Cat Kennels", w: 130, h: 380, layout: "grid-2", labels: Array.from({ length: 12 }, (_, i) => `A-${i}`) });
    expect(f.cols).toBe(2);
    expect(f.rows).toBe(6);
    expect(f.cellW).toBeCloseTo((130 - 9 - 2) / 2, 5);
    expect(f.cellH).toBeCloseTo((380 - 9 - 11 * 1.2 - 2 - 5 * 2) / 6, 5);
  });

  it("a denser room gets smaller text than a roomy one, never below the floor", () => {
    const roomy = cellFit({ name: "R", w: 120, h: 400, labels: ["A-1", "A-2", "A-3"] });
    const dense = cellFit({ name: "R", w: 120, h: 400, labels: Array.from({ length: 14 }, (_, i) => `A-${i}`) });
    expect(dense.labelPx).toBeLessThan(roomy.labelPx);
    expect(dense.labelPx).toBeGreaterThanOrEqual(LABEL_MIN_PX);
  });

  it("short wide cells put the badges beside the name; tall narrow ones stack", () => {
    expect(cellFit({ name: "Q", w: 95, h: 200, labels: ["Q-1", "Q-2", "Q-3", "Q-4", "Q-5", "Q-6", "Q-7"] }).arrangement).toBe("row");
    expect(cellFit({ name: "WW", w: 120, h: 120, layout: "grid-2", labels: ["WWD-1", "WWD-2", "WWD-3", "WWD-4"] }).arrangement).toBe("stack");
  });

  it("every room in the default layout is fitted, and the tightest cell is the Medical Room", () => {
    const fits = kennelRooms.map((r) => ({ r, f: cellFit({ name: r.name, w: r.w, h: r.h, labels: r.labels!, layout: r.layout }) }));
    for (const { f } of fits) expect(f.labelPx).toBeGreaterThanOrEqual(LABEL_MIN_PX);
    const narrowest = fits.reduce((a, b) => (b.f.cellW < a.f.cellW ? b : a));
    const shortest = fits.reduce((a, b) => (b.f.cellH < a.f.cellH ? b : a));
    expect(narrowest.r.name).toBe("Medical Room");
    expect(shortest.r.name).toBe("Medical Room");
  });

  it("estimates label width conservatively against measured Edge widths", () => {
    // Measured, Segoe UI 800: "WWD-4" 3.89em, "A-15" 2.24em, "In Foster" 4.32em.
    expect(textEm("WWD-4")).toBeGreaterThanOrEqual(3.89);
    expect(textEm("A-15")).toBeGreaterThanOrEqual(2.24);
    expect(textEm("In Foster")).toBeGreaterThanOrEqual(4.32);
  });
});
