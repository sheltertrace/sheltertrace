// Dark-mode colors for hardcoded hex values.
//
// Each helper returns `var(--d-token, originalHex)`. The --d-* tokens exist only
// in dark mode (app/globals.css), so light mode, print and print windows always
// show the original color. Keep color DATA (constants, saved kennel rooms, map
// markers) as plain hex; call these only where a style is rendered.

type Color = string | null | undefined;

interface Parsed { lum: number; chroma: number; hue: number; alpha: number }

function parse(c: string): Parsed | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c === "white" ? "#fff" : c === "black" ? "#000" : c.trim());
  if (!m) return null;
  const h = m[1].length <= 4 ? m[1].replace(/./g, "$&$&") : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const alpha = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
  const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
  let hue = 0;
  if (chroma) hue = 60 * (max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4);
  return { lum: 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b), chroma, hue, alpha };
}

function tone({ hue }: Parsed): string {
  if (hue < 16 || hue >= 338) return "danger";
  if (hue < 33) return "orange";
  if (hue < 66) return "warning";
  if (hue < 164) return "success";
  if (hue < 191) return "teal";
  if (hue < 236) return "info";
  return "purple";
}

const isGray = (p: Parsed) =>
  p.lum > 0.82 ? p.chroma <= 9 : p.lum > 0.5 ? p.chroma <= 26 : p.hue >= 200 && p.hue < 236 ? p.chroma <= 40 : p.chroma <= 22;
const isNavy = (p: Parsed) => p.lum < 0.06 && p.hue >= 200 && p.hue < 236 && p.chroma > 40;
const wrap = (name: string, c: string) => `var(--d-${name}, ${c})`;

/** Text. Light text is left alone: it sits on a colored fill. */
export function fg(c: Color): string | undefined {
  const p = c ? parse(c) : null;
  if (!c || !p) return c ?? undefined;
  if (p.lum > 0.5) return c;
  if (isNavy(p)) return wrap("heading", c);
  if (isGray(p)) return wrap(p.lum < 0.03 ? "text" : p.lum < 0.13 ? "text-secondary" : "text-muted", c);
  return wrap(`${tone(p)}-fg`, c);
}

/** Background: page surfaces, pale tints, or strong fills under white text. */
export function bg(c: Color): string | undefined {
  const p = c ? parse(c) : null;
  if (!c || !p) return c ?? undefined;
  if (p.alpha < 0.5) return wrap(isGray(p) ? "neutral-bg" : `${tone(p)}-bg`, c);
  if (isNavy(p)) return wrap("navy-fill", c);
  if (isGray(p)) {
    if (p.lum > 0.98) return wrap("surface", c);
    if (p.lum > 0.82) return wrap("surface-alt", c);
    if (p.lum > 0.5) return wrap("neutral-bg", c);
    return p.lum > 0.1 ? wrap("neutral-fill", c) : c;
  }
  if (p.lum > 0.5) return wrap(`${tone(p)}-bg`, c);
  return p.lum > 0.06 ? wrap(`${tone(p)}-fill`, c) : c;
}

/** Border color. */
export function edge(c: Color): string | undefined {
  const p = c ? parse(c) : null;
  if (!c || !p) return c ?? undefined;
  if (isNavy(p)) return wrap("heading", c);
  if (isGray(p)) return wrap(p.lum > 0.86 && p.lum < 0.98 ? "border-light" : "border", c);
  return wrap(`${tone(p)}-edge`, c);
}
