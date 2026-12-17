// Pixel threshold (https://design.how/vault/pixel-threshold), params.ts.
// VARIABLE: SEQUENCE, COLORWAYS, DEFAULTS.threshold, FINE, COARSE, HOLD_MS, COLLAPSE_MS, RESOLVE_MS, DEFAULTS.halo, DEFAULTS.keyline, DEFAULTS.keylineOffset, DEFAULTS.texture, FONT_CSS, FONT_WEIGHT. Change these freely. Everything else here is FIXED: it is the effect, so changing it makes a different visual.
export type Colorway = {
  name: string;
  ground: [number, number, number];
  ink: [number, number, number];
  paper: [number, number, number];
  fringe: [number, number, number];
};

// The ground is black in every colourway, and the shader makes black clear (see shaders.ts), so
// the word stands on the page itself: a white face in a halo of one hue. The black block shadow
// disappears with the ground.
export const COLORWAYS: Colorway[] = [
  { name: "Plural Blue", ground: [0, 0, 0], ink: [1, 1, 1], paper: [0.255, 0.39, 0.93], fringe: [0.6, 0.75, 1] },
  { name: "Ultraviolet", ground: [0, 0, 0], ink: [1, 1, 1], paper: [0.5, 0.28, 0.95], fringe: [0.85, 0.7, 1] },
  { name: "Cyan", ground: [0, 0, 0], ink: [1, 1, 1], paper: [0.1, 0.62, 0.78], fringe: [0.6, 1, 1] },
  { name: "Mint", ground: [0, 0, 0], ink: [1, 1, 1], paper: [0.1, 0.62, 0.42], fringe: [0.7, 1, 0.85] },
];

export interface ThresholdParams {
  word: string;
  threshold: number;
  cols: number;
  halo: number;
  keyline: number;
  keylineOffset: [number, number];
  italic: boolean;
  texture: number;
  magnet: boolean;
  magnetReach: number;
  parallax: number;
  pull: number;
  swim: number;
  separation: number;
  colorway: number;
}

export const DEFAULTS: ThresholdParams = {
  word: "plural",
  threshold: 0.588,
  cols: 150,
  halo: 3,
  keyline: 3,
  keylineOffset: [1, 1],
  italic: true,
  // No printed surface: on a ground that is not there it would draw the box back in.
  texture: 0,
  magnet: true,
  magnetReach: 1,
  swim: 1,
  parallax: 0.009,
  pull: 0.016,
  separation: 1,
  colorway: 0,
};

export const TEXTURE_ANGLE = 80.5;

export const TEXTURE_PERIOD = 0.0065;

export const LEVELS_IN = [5 / 255, 230 / 255] as const;
export const VIBRANCE = 0.2;

export const FONT_CSS = "var(--visual-sans)";
export const FONT_WEIGHT = 600;
