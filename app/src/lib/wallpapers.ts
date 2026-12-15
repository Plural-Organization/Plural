// Original wallpaper scenes, drawn as SVG at start-up: no image files, nothing downloaded, nothing
// anyone else owns. The halftone screen and the fade that make them read like capy.ai's are CSS
// on top (see .wallpaper in index.css), so a person's own picture gets the same treatment.
import { LOGO_ROWS } from "./logo-grid";

/** A living scene, drawn from moving layers (components/LiveScene) instead of one still picture. */
export type LiveKind = "aero" | "chrome" | "iris" | "symbols" | "peak" | "dots" | "phase";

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
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function stars(seed: number, count: number, maxY: number, colour = "#ffffff"): string {
  const next = random(seed);
  let out = "";
  for (let index = 0; index < count; index += 1) {
    const r = next() < 0.92 ? 0.6 + next() * 0.9 : 1.6 + next() * 1.4;
    out += `<circle cx="${(next() * W).toFixed(1)}" cy="${(next() * maxY).toFixed(1)}" r="${r.toFixed(2)}" fill="${colour}" opacity="${(0.25 + next() * 0.75).toFixed(2)}"/>`;
  }
  return out;
}

/** A ridge line across the width, as a closed path down to the bottom. */
function ridge(seed: number, base: number, amplitude: number, roughness: number): string {
  const next = random(seed);
  const points: [number, number][] = [];
  const steps = 26;
  for (let index = 0; index <= steps; index += 1) {
    const x = (index / steps) * W;
    const wave = Math.sin(index * 0.55 + seed) * amplitude * 0.5 + Math.sin(index * 1.7 + seed * 2) * amplitude * 0.25;
    points.push([x, base - wave - next() * amplitude * roughness]);
  }
  return `M0 ${H} L${points.map(([x, y]) => `${x.toFixed(0)} ${y.toFixed(0)}`).join(" L")} L${W} ${H} Z`;
}

function svg(defs: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><defs>${defs}</defs>${body}</svg>`;
}

function nightfall(): string {
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b0726"/><stop offset=".55" stop-color="#3b1d78"/><stop offset="1" stop-color="#7a3fb8"/></linearGradient>
     <radialGradient id="m" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff6e8"/><stop offset=".6" stop-color="#ffd9f0"/><stop offset="1" stop-color="#ffd9f0" stop-opacity="0"/></radialGradient>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/>${stars(7, 260, 560)}
     <circle cx="760" cy="210" r="170" fill="url(#m)" opacity=".35"/><circle cx="760" cy="210" r="80" fill="#fff4ea"/>
     <path d="${ridge(3, 650, 220, 0.5)}" fill="#2a1460"/><path d="${ridge(11, 760, 160, 0.4)}" fill="#1b0d44"/><path d="${ridge(19, 870, 110, 0.3)}" fill="#0f0728"/>`,
  );
}

function sakura(): string {
  const next = random(41);
  let petals = "";
  for (let index = 0; index < 70; index += 1) {
    const x = next() * W;
    const y = next() * H;
    const size = 5 + next() * 9;
    petals += `<ellipse cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" rx="${size.toFixed(1)}" ry="${(size * 0.55).toFixed(1)}" transform="rotate(${(next() * 180).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)})" fill="#ffc2dc" opacity="${(0.35 + next() * 0.6).toFixed(2)}"/>`;
  }
  let blossoms = "";
  const branch = random(5);
  for (let index = 0; index < 120; index += 1) {
    const t = branch();
    const x = 40 + t * 900 + (branch() - 0.5) * 160;
    const y = 120 + Math.sin(t * 3.2) * 90 + t * 120 + (branch() - 0.5) * 130;
    blossoms += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(7 + branch() * 16).toFixed(1)}" fill="${branch() < 0.5 ? "#ff9ccb" : "#ffd1e6"}" opacity="${(0.55 + branch() * 0.45).toFixed(2)}"/>`;
  }
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a0b2e"/><stop offset=".6" stop-color="#5a1f5e"/><stop offset="1" stop-color="#e0729c"/></linearGradient>
     <radialGradient id="m" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffe6f1"/><stop offset=".7" stop-color="#ffb3d1" stop-opacity=".5"/><stop offset="1" stop-color="#ffb3d1" stop-opacity="0"/></radialGradient>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/>${stars(13, 120, 420, "#ffe3f0")}
     <circle cx="1080" cy="430" r="360" fill="url(#m)" opacity=".5"/><circle cx="1080" cy="430" r="210" fill="#ffd9e8"/>
     <path d="M-20 160 C 200 140, 360 250, 560 240 S 860 330, 980 300" stroke="#2a0f24" stroke-width="22" fill="none" stroke-linecap="round"/>
     <path d="M330 220 C 380 300, 460 330, 520 420" stroke="#2a0f24" stroke-width="10" fill="none" stroke-linecap="round"/>
     <path d="M640 260 C 700 200, 760 190, 820 150" stroke="#2a0f24" stroke-width="8" fill="none" stroke-linecap="round"/>
     ${blossoms}${petals}
     <path d="${ridge(29, 900, 70, 0.3)}" fill="#24081f"/>`,
  );
}

function neonCity(): string {
  const next = random(23);
  let buildings = "";
  let windows = "";
  for (let layer = 0; layer < 3; layer += 1) {
    let x = -40;
    const shade = ["#1d1240", "#140b30", "#0b0620"][layer];
    while (x < W) {
      const width = 50 + next() * 110;
      const height = (220 + next() * 380) * (1 - layer * 0.18);
      const top = H - height - layer * 10;
      buildings += `<rect x="${x.toFixed(0)}" y="${top.toFixed(0)}" width="${width.toFixed(0)}" height="${height.toFixed(0)}" fill="${shade}"/>`;
      if (layer === 2) {
        for (let wy = top + 16; wy < H - 20; wy += 22) {
          for (let wx = x + 10; wx < x + width - 10; wx += 16) {
            if (next() < 0.28) windows += `<rect x="${wx.toFixed(0)}" y="${wy.toFixed(0)}" width="6" height="9" fill="${next() < 0.5 ? "#ff5fd2" : "#6ee7ff"}" opacity="${(0.5 + next() * 0.5).toFixed(2)}"/>`;
          }
        }
      }
      x += width + next() * 14;
    }
  }
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#090418"/><stop offset=".5" stop-color="#3a0f5c"/><stop offset=".8" stop-color="#b0257a"/><stop offset="1" stop-color="#ff6aa8"/></linearGradient>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/>${stars(31, 140, 380)}
     <circle cx="800" cy="560" r="170" fill="#ff7ab8" opacity=".85"/>
     ${[0, 1, 2, 3, 4].map((index) => `<rect x="600" y="${520 + index * 26}" width="400" height="${8 - index}" fill="#3a0f5c"/>`).join("")}
     ${buildings}${windows}`,
  );
}

function aurora(): string {
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#03111c"/><stop offset="1" stop-color="#0a2f3a"/></linearGradient>
     <linearGradient id="a" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2dd4bf" stop-opacity="0"/><stop offset=".35" stop-color="#34d399"/><stop offset=".7" stop-color="#22d3ee"/><stop offset="1" stop-color="#a78bfa" stop-opacity="0"/></linearGradient>
     <filter id="b"><feGaussianBlur stdDeviation="38"/></filter>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/>${stars(53, 300, 900)}
     <g filter="url(#b)" opacity=".85"><path d="M-100 420 C 300 200, 600 520, 900 300 S 1400 160, 1700 330" stroke="url(#a)" stroke-width="140" fill="none"/>
     <path d="M-100 560 C 260 400, 700 640, 1000 470 S 1500 380, 1700 520" stroke="url(#a)" stroke-width="80" fill="none" opacity=".6"/></g>
     <path d="${ridge(61, 860, 120, 0.5)}" fill="#04131b"/><path d="${ridge(67, 930, 70, 0.3)}" fill="#020a0f"/>`,
  );
}

function nebula(): string {
  return svg(
    `<radialGradient id="a" cx=".3" cy=".35" r=".45"><stop offset="0" stop-color="#7c3aed" stop-opacity=".9"/><stop offset="1" stop-color="#7c3aed" stop-opacity="0"/></radialGradient>
     <radialGradient id="b" cx=".72" cy=".6" r=".5"><stop offset="0" stop-color="#ec4899" stop-opacity=".75"/><stop offset="1" stop-color="#ec4899" stop-opacity="0"/></radialGradient>
     <radialGradient id="c" cx=".55" cy=".3" r=".35"><stop offset="0" stop-color="#38bdf8" stop-opacity=".6"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></radialGradient>`,
    `<rect width="${W}" height="${H}" fill="#06040f"/><rect width="${W}" height="${H}" fill="url(#a)"/><rect width="${W}" height="${H}" fill="url(#b)"/><rect width="${W}" height="${H}" fill="url(#c)"/>${stars(71, 420, H)}`,
  );
}

function dunes(): string {
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b1430"/><stop offset=".55" stop-color="#c2553f"/><stop offset="1" stop-color="#f4a259"/></linearGradient>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/><circle cx="420" cy="470" r="120" fill="#ffd8a8" opacity=".95"/>
     <path d="M0 720 C 300 600, 600 760, 900 650 S 1400 600, 1600 700 L1600 1000 L0 1000 Z" fill="#a8432f"/>
     <path d="M0 820 C 400 700, 700 860, 1100 760 S 1500 760, 1600 800 L1600 1000 L0 1000 Z" fill="#7a2c24"/>
     <path d="M0 920 C 300 860, 800 960, 1600 880 L1600 1000 L0 1000 Z" fill="#4a1a1c"/>`,
  );
}

function ocean(): string {
  let waves = "";
  for (let index = 0; index < 22; index += 1) {
    const y = 600 + index * 18;
    const half = 30 + index * 14;
    waves += `<rect x="${800 - half}" y="${y}" width="${half * 2}" height="${2 + index * 0.25}" fill="#ffd2a1" opacity="${(0.7 - index * 0.028).toFixed(2)}"/>`;
  }
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0c1440"/><stop offset=".55" stop-color="#6b3a8c"/><stop offset=".6" stop-color="#f08a6b"/><stop offset="1" stop-color="#0b1235"/></linearGradient>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/>${stars(89, 160, 420)}<circle cx="800" cy="600" r="150" fill="#ffc48a"/><rect y="600" width="${W}" height="400" fill="#0b1235" opacity=".92"/>${waves}`,
  );
}

function pluralMark(): string {
  const width = Math.max(...LOGO_ROWS.map((row) => row.length));
  const cell = 26;
  const x0 = W / 2 - (width * cell) / 2;
  const y0 = H / 2 - (LOGO_ROWS.length * cell) / 2;
  let pixels = "";
  LOGO_ROWS.forEach((row, y) => {
    [...row].forEach((char, x) => {
      if (char === "#") pixels += `<rect x="${x0 + x * cell}" y="${y0 + y * cell}" width="${cell - 3}" height="${cell - 3}" rx="3" fill="url(#g)"/>`;
    });
  });
  return svg(
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#93c5fd"/><stop offset=".5" stop-color="#a78bfa"/><stop offset="1" stop-color="#f0abfc"/></linearGradient>
     <radialGradient id="r" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#4338ca" stop-opacity=".55"/><stop offset="1" stop-color="#4338ca" stop-opacity="0"/></radialGradient>`,
    `<rect width="${W}" height="${H}" fill="#07060f"/><rect width="${W}" height="${H}" fill="url(#r)"/>${pixels}`,
  );
}

/** The still of a living scene for the picker: its colours as a few soft blots. */
function still(base: [string, string], blots: [string, number, number, number][]): string {
  return svg(
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${base[0]}"/><stop offset="1" stop-color="${base[1]}"/></linearGradient><filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="90"/></filter>`,
    `<rect width="${W}" height="${H}" fill="url(#s)"/><g filter="url(#b)">${blots.map(([colour, cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${colour}"/>`).join("")}</g>`,
  );
}

export const WALLPAPERS: Wallpaper[] = [
  { id: "peak", name: "Peak", tint: "#2b5bff", live: "peak", svg: still(["#0b0c10", "#101632"], [["#2b5bff", 800, 900, 420], ["#6e97ff", 800, 760, 260], ["#bbd0ff", 800, 640, 140]]) },
  { id: "aero", name: "Aero", tint: "#0ea5e9", live: "aero", svg: still(["#bfe9ff", "#eafff3"], [["#ffffff", 1200, 180, 260], ["#5cc8ff", 400, 620, 300], ["#8df0c2", 1100, 760, 280]]) },
  { id: "chrome", name: "Chrome", tint: "#64748b", live: "chrome", svg: still(["#eef0f5", "#c9ced9"], [["#ffffff", 500, 300, 300], ["#8d96aa", 1100, 520, 320], ["#f3d9ff", 700, 800, 240]]) },
  { id: "iris", name: "Iridescent", tint: "#a855f7", live: "iris", svg: still(["#fdf2ff", "#e8f6ff"], [["#ffb3e6", 420, 300, 300], ["#9ee7ff", 1150, 360, 320], ["#c9b6ff", 800, 760, 320], ["#fff3a8", 1350, 820, 220]]) },
  { id: "symbols", name: "Symbols", tint: "#6d3bf5", live: "symbols", svg: still(["#0d0f24", "#141838"], [["#6d3bf5", 460, 340, 280], ["#a9c2ff", 1120, 620, 240], ["#4b3bff", 820, 200, 200]]) },
  { id: "dots", name: "Dots", tint: "#3d4a7a", live: "dots", svg: still(["#0b0c10", "#161a2b"], [["#1f2540", 500, 400, 300], ["#1f2540", 1100, 600, 300]]) },
  { id: "phase", name: "Phase table", tint: "#8298ab", live: "phase", svg: still(["#0b0d11", "#151a22"], [["#9fb4c4", 500, 400, 160], ["#2c4152", 1100, 600, 260]]) },
  { id: "nightfall", name: "Nightfall", tint: "#8b5cf6", svg: nightfall() },
  { id: "sakura", name: "Sakura moon", tint: "#ec4899", svg: sakura() },
  { id: "neon", name: "Neon city", tint: "#d946ef", svg: neonCity() },
  { id: "aurora", name: "Aurora", tint: "#14b8a6", svg: aurora() },
  { id: "nebula", name: "Nebula", tint: "#a855f7", svg: nebula() },
  { id: "dunes", name: "Dunes", tint: "#f97316", svg: dunes() },
  { id: "ocean", name: "Ocean dusk", tint: "#fb7185", svg: ocean() },
  { id: "plural", name: "Plural", tint: "#6366f1", svg: pluralMark() },
];

export function wallpaperUrl(wallpaper: Wallpaper): string {
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(wallpaper.svg)}")`;
}
