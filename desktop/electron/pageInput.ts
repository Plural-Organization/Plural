// How the agent names a site and a key in the built-in browser (ADR 0065).
import { isLoopbackHost } from "../../client/src/preview.ts";

/** How a site is named to the agent and to its rules: this computer's by port, another by its origin. */
export function siteOf(address: string): string | null {
  try {
    const url = new URL(address);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!isLoopbackHost(url.hostname)) return url.origin;
    const port = url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
    return `localhost:${port}`;
  } catch {
    return null;
  }
}

/** An answer of this computer's server, made to be asked for again the next time whatever it says of keeping it: small
 * servers say nothing, or an hour. Only a file whose name changes with what is in it stays. */
export function askedAgain(headers: Record<string, string[]>): Record<string, string[]> {
  const rules = Object.entries(headers).filter(([name]) => name.toLowerCase() === "cache-control");
  if (rules.some(([, values]) => /\b(immutable|no-store)\b/i.test(values.join()))) return headers;
  const rest = Object.entries(headers).filter(([name]) => !["cache-control", "expires"].includes(name.toLowerCase()));
  return { ...Object.fromEntries(rest), "Cache-Control": ["no-cache"] };
}

// By the browser's name, what Electron calls it and the letter it makes.
const KEYS: Record<string, { native?: string; text?: string }> = {
  Enter: { text: "\r" },
  Tab: { text: "\t" },
  Escape: {},
  Backspace: {},
  Delete: {},
  ArrowUp: { native: "Up" },
  ArrowDown: { native: "Down" },
  ArrowLeft: { native: "Left" },
  ArrowRight: { native: "Right" },
  Home: {},
  End: {},
  PageUp: {},
  PageDown: {},
  Space: { text: " " },
};
type Modifier = "alt" | "control" | "meta" | "shift";
const MODIFIERS: Record<string, Modifier> = { alt: "alt", option: "alt", control: "control", ctrl: "control", meta: "meta", cmd: "meta", command: "meta", shift: "shift" };

export interface KeyPress {
  key: string;
  code: string;
  /** What Electron calls the key. */
  native: string;
  text?: string;
  modifiers: Modifier[];
}

/** "Control+A", "Enter" or "x" as the browser takes a key; null for what is no key. */
export function keyPress(words: string): KeyPress | null {
  const parts = words === "+" ? ["+"] : words.split("+").map((part) => part.trim());
  const last = parts.pop() ?? "";
  const modifiers: Modifier[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (modifier === undefined) return null;
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  const named = Object.keys(KEYS).find((key) => key.toLowerCase() === (last === " " ? "space" : last.toLowerCase()));
  if (named !== undefined) {
    const { native = named, text } = KEYS[named]!;
    return { key: named === "Space" ? " " : named, code: named, native, modifiers, ...(text !== undefined ? { text } : {}) };
  }
  if ([...last].length !== 1) return null;
  const upper = last.toUpperCase();
  const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^\d$/.test(last) ? `Digit${last}` : "";
  const key = modifiers.includes("shift") ? upper : last;
  return { key, code, native: key, text: key, modifiers };
}
