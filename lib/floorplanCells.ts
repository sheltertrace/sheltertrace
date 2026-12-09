// Virtual Shelter: type size and arrangement for the kennel cells of a room.
//
// Every cell in a room is the same size, and that size follows from the room's
// box in the shelter config (w, h, number of kennels, columns). So the largest
// text that fits can be worked out from the config, per room, before render:
// big in roomy rooms, smaller in dense ones, never spilling out of the cell.
// The floorplan transform then scales the whole result.
//
// A cell holds a kennel label, an occupant name and three status badges
// (intake, spay/neuter, rabies). Two arrangements, whichever allows larger text:
//   stack:      LABEL            row:  [IN!] LABEL
//           [IN!] name                 [S/N] name [R]
//           [S/N]      [R]
// Stack suits tall cells; row suits short, wide ones.
//
// Widths below are measured in Edge with the app font stack (Segoe UI, bold),
// in em of the element's own font size, and rounded up.

export const ROOM_BORDER = 1.5;
export const ROOM_PAD = 3;
export const GRID_GAP = 2;
export const TITLE_MAX_PX = 11;
export const TITLE_MIN_PX = 7;
export const TITLE_LINE = 1.2;
export const TITLE_MARGIN = 2;

export const CELL_BORDER = 1;
export const CELL_PAD_X = 2;
export const CELL_PAD_Y = 1;

/** Sizes relative to the kennel label (the cell's font size, 1em). */
export const NAME_EM = 0.9;
export const BADGE_EM = 0.75;
export const LABEL_LINE = 1.15;
export const NAME_LINE = 1.2;
export const BADGE_LINE = 1.2;
export const BADGE_PAD_EM = 0.3;   // each side, in the badge's own em
export const BADGE_BORDER = 1;     // each side, px
export const GAP_EM = 0.25;        // between items in a row

/** Label size bounds, px. 12 reads easily; 5 is only reached by a room too small to hold the kennels. */
export const LABEL_MAX_PX = 12;
export const LABEL_MIN_PX = 5;

// Widest of each badge's states (S/N✗, R✗, IN!), em at the badge's font size.
const FIXED_BADGE_W = 2.69;
const RABIES_BADGE_W = 1.5;
const INTAKE_BADGE_W = 1.53;
/**
 * A name of up to about nine letters must show in full ("JellyBean" measures
 * 4.2em at weight 600). Only longer names are cut, or a name sharing its line
 * with the intake flag in a narrow stacked cell, which keeps about four letters.
 */
const NAME_FULL_W = 4.3;
const NAME_MIN_W = 2.8;

/** Conservative bold width of a label or title, em (measured: "WWD-4" 3.89, "A-15" 2.24). */
export function textEm(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (ch === "W" || ch === "M") w += 1.06;
    else if (/[A-Z]/.test(ch)) w += 0.78;
    else if (/[0-9]/.test(ch)) w += 0.62;
    else if (ch === " ") w += 0.3;
    else if (ch === "-" || ch === "–") w += 0.42;
    else if (/[a-z]/.test(ch)) w += 0.64;
    else w += 0.8;
  }
  return w;
}

export interface RoomBox { name: string; w: number; h: number; labels: string[]; layout?: string }

export interface CellFit {
  arrangement: "stack" | "row";
  /** Kennel label size in layout px; everything else in the cell is in em of this. */
  labelPx: number;
  titlePx: number;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
}

const badgeW = (textW: number, s: number) => BADGE_EM * s * (textW + 2 * BADGE_PAD_EM) + 2 * BADGE_BORDER;
const badgeH = (s: number) => BADGE_EM * s * BADGE_LINE + 2 * BADGE_BORDER;

function needs(arr: "stack" | "row", s: number, labelW: number): { w: number; h: number } {
  const gap = GAP_EM * s;
  const chromeW = 2 * (CELL_BORDER + CELL_PAD_X);
  const chromeH = 2 * (CELL_BORDER + CELL_PAD_Y);
  const top = Math.max(LABEL_LINE * s, badgeH(s));
  const topW = badgeW(INTAKE_BADGE_W, s) + gap + labelW * s;
  const name = NAME_LINE * NAME_EM * s;
  const badges = badgeW(FIXED_BADGE_W, s) + gap + badgeW(RABIES_BADGE_W, s);
  if (arr === "stack") {
    // The intake flag rides on the name line, so the label line is the label alone.
    const nameW = Math.max(NAME_FULL_W * NAME_EM * s, badgeW(INTAKE_BADGE_W, s) + gap + NAME_MIN_W * NAME_EM * s);
    return {
      w: chromeW + Math.max(labelW * s, nameW, badges),
      h: chromeH + LABEL_LINE * s + Math.max(name, badgeH(s)) + badgeH(s),
    };
  }
  return {
    w: chromeW + Math.max(topW, badges + gap + NAME_FULL_W * NAME_EM * s + gap),
    h: chromeH + top + Math.max(name, badgeH(s)),
  };
}

function largestFit(arr: "stack" | "row", cellW: number, cellH: number, labelW: number): number {
  for (let s = LABEL_MAX_PX; s >= LABEL_MIN_PX; s -= 0.25) {
    const n = needs(arr, s, labelW);
    if (n.w <= cellW && n.h <= cellH) return s;
  }
  return 0;
}

export function cellFit(room: RoomBox): CellFit {
  const cols = room.layout === "grid-2" ? 2 : 1;
  const rows = Math.max(1, Math.ceil(room.labels.length / cols));
  const innerW = room.w - 2 * (ROOM_BORDER + ROOM_PAD);
  const titlePx = Math.max(TITLE_MIN_PX, Math.min(TITLE_MAX_PX, Math.floor(innerW / Math.max(1, textEm(room.name)) * 4) / 4));
  const innerH = room.h - 2 * (ROOM_BORDER + ROOM_PAD) - titlePx * TITLE_LINE - TITLE_MARGIN;
  const cellW = (innerW - GRID_GAP * (cols - 1)) / cols;
  const cellH = (innerH - GRID_GAP * (rows - 1)) / rows;
  const labelW = Math.max(0, ...room.labels.map(textEm));
  const stack = largestFit("stack", cellW, cellH, labelW);
  const row = largestFit("row", cellW, cellH, labelW);
  const arrangement = row > stack ? "row" : "stack";
  const labelPx = Math.max(LABEL_MIN_PX, Math.max(stack, row));
  return { arrangement, labelPx, titlePx, cols, rows, cellW, cellH };
}
