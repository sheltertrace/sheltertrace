import { describe, expect, it } from "vitest";
import { floorplanScale, FLOORPLAN_MAX_SCALE, FLOORPLAN_MIN_SCALE } from "@/lib/floorplanScale";

describe("floorplanScale", () => {
  it("fits whichever of width or height binds", () => {
    expect(floorplanScale(1600, 2000, 800, 600)).toBe(2);    // width binds
    expect(floorplanScale(3000, 900, 800, 600)).toBe(1.5);   // height binds
  });

  it("never shrinks below the drawn size: a small screen scrolls instead", () => {
    expect(floorplanScale(500, 300, 800, 600)).toBe(FLOORPLAN_MIN_SCALE);
  });

  it("stops growing at the cap on a large monitor", () => {
    expect(floorplanScale(8000, 8000, 800, 600)).toBe(FLOORPLAN_MAX_SCALE);
  });

  it("rounds down so the scaled plan never overflows the space it measured", () => {
    const s = floorplanScale(1234, 5000, 780, 580);
    expect(780 * s).toBeLessThanOrEqual(1234);
    expect(s).toBe(1.58);
  });

  it("an unmeasured dimension does not bind; nothing measured stays at the floor", () => {
    expect(floorplanScale(1600, 0, 800, 600)).toBe(2);
    expect(floorplanScale(0, 0, 800, 600)).toBe(FLOORPLAN_MIN_SCALE);
    expect(floorplanScale(NaN, NaN, 800, 600)).toBe(FLOORPLAN_MIN_SCALE);
    expect(floorplanScale(1600, 1200, 0, 0)).toBe(FLOORPLAN_MIN_SCALE);
  });
});
