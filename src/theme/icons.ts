import { simple } from "../pathux.js";

const SVG_PREFIX = "data:image/svg+xml;base64,";

/** Map a dark neutral grey to a light one; leave saturated and already-light colors alone. */
function lightenDarkGrey(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const isGrey = Math.max(r, g, b) - Math.min(r, g, b) < 16;
  const v = (r + g + b) / 3;
  if (!isGrey || v >= 0x80) {
    return hex;
  }
  const out = Math.round(217 - v * 0.5)
    .toString(16)
    .padStart(2, "0");
  return `#${out}${out}${out}`;
}

/**
 * path.ux's default icon sheet draws its glyphs in near-black (some only through SVG's
 * implicit black fill), which vanishes on a dark theme. Lighten the dark greys and give
 * unfilled shapes a light default fill; colored parts are left as drawn.
 */
export function makeDarkIconSheet(): HTMLImageElement {
  let svg = atob(simple.iconSvg.slice(SVG_PREFIX.length));
  svg = svg.replace(/#[0-9a-fA-F]{6}\b/g, (c) => lightenDarkGrey(c.toLowerCase()));

  // a stylesheet rule beats SVG's default fill but loses to each element's inline style
  const defaultFill = "<style>path,rect,circle,ellipse,polygon{fill:#d9dbdd}</style>";
  svg = svg.replace(/<svg\b[^>]*>/, (open) => open + defaultFill);

  const img = document.createElement("img");
  img.src = SVG_PREFIX + btoa(svg);
  return img;
}
