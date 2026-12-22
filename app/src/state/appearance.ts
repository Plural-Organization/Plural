// How the app looks, chosen in Settings → Appearance and kept in this window's storage: light or
// dark, the accent colour, and the wallpaper behind new sessions (one of ours or the person's own).
import { WALLPAPERS } from "~/lib/wallpapers";
import { useSyncExternalStore } from "react";
import { trackSetting } from "~/lib/analytics";

export type Mode = "system" | "light" | "dark";

export interface Accent {
  id: string;
  name: string;
  /** The primary colour in light and in dark mode. */
  light: string;
  dark: string;
}

export const ACCENTS: Accent[] = [
  { id: "blue", name: "Blue", light: "oklch(0.488 0.217 264)", dark: "oklch(0.571 0.21 264)" },
  { id: "violet", name: "Violet", light: "oklch(0.52 0.22 293)", dark: "oklch(0.62 0.2 293)" },
  { id: "pink", name: "Pink", light: "oklch(0.58 0.22 350)", dark: "oklch(0.68 0.19 350)" },
  { id: "orange", name: "Ember", light: "oklch(0.62 0.19 45)", dark: "oklch(0.7 0.17 50)" },
  { id: "emerald", name: "Emerald", light: "oklch(0.56 0.14 162)", dark: "oklch(0.68 0.14 162)" },
  { id: "mono", name: "Mono", light: "oklch(0.22 0.005 286)", dark: "oklch(0.93 0.004 286)" },
];

export interface Appearance {
  mode: Mode;
  accent: string;
  /** A wallpaper id, "custom" for the person's own picture, or "none". */
  wallpaper: string;
  /** How much the wallpaper is darkened under the text, 0 to 1. */
  dim: number;
  halftone: boolean;
  /** Show the wallpaper behind sessions with messages too, not only empty ones. */
  behindChats: boolean;
  /** The person's own picture, downscaled, as a data URL. */
  custom: string | null;
}

const KEY = "plural.desktop.appearance";
export const DEFAULT_APPEARANCE: Appearance = { mode: "system", accent: "blue", wallpaper: "aero", dim: 0.28, halftone: false, behindChats: true, custom: null };

function load(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Appearance>;
    const legacy = localStorage.getItem("plural.desktop.theme");
    // The first default was a dotted night scene. Someone who never chose otherwise gets today's default;
    // anyone who picked a scene, or turned the dots off, keeps exactly what they chose.
    // Asked once: after that, choosing the dotted night scene again is a choice like any other.
    const moved = localStorage.getItem(`${KEY}.defaults`) === "2";
    if (!moved) localStorage.setItem(`${KEY}.defaults`, "2");
    const untouched = !moved && saved.wallpaper === "nightfall" && saved.halftone === true;
    // A scene that is no longer offered (the eight painted ones went in 0.4.13) is today's default:
    // without this its page would have no backdrop at all.
    const gone = saved.wallpaper !== undefined && saved.wallpaper !== "custom" && saved.wallpaper !== "none" && !WALLPAPERS.some((item) => item.id === saved.wallpaper);
    return { ...DEFAULT_APPEARANCE, ...(legacy === "light" || legacy === "dark" ? { mode: legacy } : {}), ...saved, ...(untouched || gone ? { wallpaper: DEFAULT_APPEARANCE.wallpaper, halftone: false } : {}) };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

let current = load();
const listeners = new Set<() => void>();
const media = window.matchMedia("(prefers-color-scheme: dark)");

// Screens drawn on a dark scene of their own hold the whole window dark while they are up, menus included.
let holds = 0;

export function isDark(appearance: Appearance = current): boolean {
  return holds > 0 || appearance.mode === "dark" || (appearance.mode === "system" && media.matches);
}

export function applyAppearance(appearance: Appearance = current): void {
  const root = document.documentElement;
  const dark = isDark(appearance);
  root.classList.toggle("dark", dark);
  const accent = ACCENTS.find((item) => item.id === appearance.accent) ?? ACCENTS[0]!;
  root.style.setProperty("--primary", dark ? accent.dark : accent.light);
  root.style.setProperty("--primary-foreground", accent.id === "mono" && dark ? "oklch(0.16 0.004 286)" : "white");
}

media.addEventListener("change", () => {
  applyAppearance();
  listeners.forEach((listener) => listener());
});

/** Keeps the window dark until the returned function is called; the chosen theme is not changed. */
export function holdDark(): () => void {
  const change = (by: 1 | -1) => {
    holds += by;
    applyAppearance();
    listeners.forEach((listener) => listener());
  };
  change(1);
  return () => change(-1);
}

export function setAppearance(change: Partial<Appearance>): void {
  // The custom picture's key says a picture was chosen; the picture itself never leaves.
  trackSetting(...Object.keys(change).filter((key) => change[key as keyof Appearance] !== current[key as keyof Appearance]));
  current = { ...current, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // A picture too large for storage still shows until the window closes.
  }
  applyAppearance();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, () => current);
}

/** Whether the app is dark now; also follows the system, which changes no setting. */
export function useDark(): boolean {
  return useSyncExternalStore(subscribe, () => isDark());
}

/** A picture the person picked, shrunk to fit a window so it keeps in storage. */
export function shrinkPicture(file: File, maxWidth = 2200): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, maxWidth / image.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.86));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file is not a picture this app can read."));
    };
    image.src = url;
  });
}
