// Original wallpaper scenes, drawn as SVG at start-up: no image files, nothing downloaded, nothing
// anyone else owns. The halftone screen and the fade that make them read like capy.ai's are CSS
// on top (see .wallpaper in index.css), so a person's own picture gets the same treatment.

/** A living scene, drawn from moving layers (components/LiveScene) instead of one still picture. */
export type LiveKind = "aero" | "chrome" | "iris" | "symbols" | "dots" | "phase";

export interface Wallpaper {
  id: string;
  name: string;
  /** Set for a living scene; its `svg` is then only the still shown in the picker. */
  live?: LiveKind;
  /** The colour the scene leans on, offered as the accent when it is picked. */
  tint: string;
  svg: string;
}

const W = 1600;
const H = 1000;

/** The same stars every time for the same scene. */
function svg(defs: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><defs>${defs}</defs>${body}</svg>`;
}

function still(base: [string, string], blots: [string, number, number, number][]): string {
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${base[0]}"/><stop offset="1" stop-color="${base[1]}"/></linearGradient><filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="90"/></filter>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/><g filter="url(#b)">${blots.map(([colour, cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${colour}"/>`).join("")}</g>`,
  );
}

export const WALLPAPERS: Wallpaper[] = [
  { id: "aero", name: "Aero", tint: "#0ea5e9", live: "aero", svg: still(["#bfe9ff", "#eafff3"], [["#ffffff", 1200, 180, 260], ["#5cc8ff", 400, 620, 300], ["#8df0c2", 1100, 760, 280]]) },
  { id: "chrome", name: "Chrome", tint: "#64748b", live: "chrome", svg: still(["#eef0f5", "#c9ced9"], [["#ffffff", 500, 300, 300], ["#8d96aa", 1100, 520, 320], ["#f3d9ff", 700, 800, 240]]) },
  { id: "iris", name: "Iridescent", tint: "#a855f7", live: "iris", svg: still(["#fdf2ff", "#e8f6ff"], [["#ffb3e6", 420, 300, 300], ["#9ee7ff", 1150, 360, 320], ["#c9b6ff", 800, 760, 320], ["#fff3a8", 1350, 820, 220]]) },
  { id: "symbols", name: "Symbols", tint: "#6d3bf5", live: "symbols", svg: still(["#0d0f24", "#141838"], [["#6d3bf5", 460, 340, 280], ["#a9c2ff", 1120, 620, 240], ["#4b3bff", 820, 200, 200]]) },
  { id: "dots", name: "Dots", tint: "#3d4a7a", live: "dots", svg: still(["#0b0c10", "#161a2b"], [["#1f2540", 500, 400, 300], ["#1f2540", 1100, 600, 300]]) },
  { id: "phase", name: "Phase table", tint: "#8298ab", live: "phase", svg: still(["#0b0d11", "#151a22"], [["#9fb4c4", 500, 400, 160], ["#2c4152", 1100, 600, 260]]) },
];

export function wallpaperUrl(wallpaper: Wallpaper): string {
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(wallpaper.svg)}")`;
}
