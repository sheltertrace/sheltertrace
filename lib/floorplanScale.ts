// Virtual Shelter: how much to scale the floorplan to fill its space.
//
// The floorplan is drawn in fixed layout pixels that match the building, so it
// is scaled as one picture, never reflowed. The scale fits whichever of width
// or height binds, within a floor and a cap:
//   - FLOOR 1: never smaller than the drawn size. The corner tags are 5px text
//     at 1x; shrinking them would make them unreadable, so a small screen
//     scrolls instead (as it always has).
//   - CAP 2.5: on a large monitor the kennels stop growing rather than turning
//     into billboards.

export const FLOORPLAN_MIN_SCALE = 1;
export const FLOORPLAN_MAX_SCALE = 2.5;

export function floorplanScale(
  availW: number, availH: number,
  canvasW: number, canvasH: number,
  min = FLOORPLAN_MIN_SCALE, max = FLOORPLAN_MAX_SCALE,
): number {
  if (!(canvasW > 0 && canvasH > 0)) return min;
  // Unmeasured (0, NaN) dimensions do not bind; with neither measured, stay at the floor.
  const fits = [availW / canvasW, availH / canvasH].filter((s) => Number.isFinite(s) && s > 0);
  if (fits.length === 0) return min;
  const s = Math.min(...fits);
  // Round down to 1/100 so a sub-pixel jitter in the measurement cannot
  // flip the scale back and forth, and the result never overflows its box.
  return Math.min(max, Math.max(min, Math.floor(s * 100) / 100));
}
