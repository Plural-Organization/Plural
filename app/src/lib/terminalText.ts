// What the terminal card works out from text and numbers alone.
import { parsePreviewInput } from "@plural/client";

/** The part of a piece of output the page has not written yet; null when some before it was missed. */
export function newPart(have: number, piece: { text: string; end: number }): string | null {
  const missing = piece.end - have;
  if (missing <= 0) return "";
  return missing > piece.text.length ? null : piece.text.slice(piece.text.length - missing);
}

// Colours, cursor moves and titles: Vite prints a port in bold, in the middle of the address.
// eslint-disable-next-line no-control-regex
const CODES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
const SERVER = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})(\/[^\s"'<>)\]]*)?/g;

export interface Server {
  port: number;
  path: string;
}

/** The last dev server's address in some output, or null. */
export function serverIn(output: string): Server | null {
  if (!output.includes("://")) return null;
  const found = [...output.replace(CODES, "").matchAll(SERVER)].at(-1);
  const port = Number(found?.[1]);
  if (found === undefined || port < 1 || port > 65535) return null;
  const path = found[2] ?? "/";
  return { port, path: parsePreviewInput(`localhost:${port}${path}`).ok ? path : "/" };
}

/** The longest piece of a terminal that goes to the agent; of a longer one, its end, where the error is. */
export const QUOTE_CHARS = 20_000;

export function quotable(selected: string): string {
  const text = selected.replace(/[ \t]+$/gm, "").replace(/^\n+|\s+$/g, "");
  return text.length > QUOTE_CHARS ? `…${text.slice(-QUOTE_CHARS)}` : text;
}

export const CARD_MIN = 360;
export const CARD_MARGIN = 12;
const CHAT_MIN = 400;

/** How wide the card is in a session this wide, and whether the chat fits beside it or it lies over the chat. */
export function cardLayout(session: number, wanted: number): { width: number; beside: boolean } {
  const free = session - CARD_MARGIN * 2;
  if (free - CHAT_MIN >= CARD_MIN) return { width: Math.min(wanted, free - CHAT_MIN), beside: true };
  return { width: Math.max(0, Math.min(wanted, free)), beside: false };
}
