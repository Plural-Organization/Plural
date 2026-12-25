// Plural's own stickers: short words printed in hard pixel blocks, a light face in a halo of one
// colour. They are drawn by the app from the word itself, so there is no picture file and nothing
// anyone else owns. A sticker travels as a message whose whole text is its code; an app that does
// not know stickers shows the code.

export interface Sticker {
  id: string;
  /** What is printed. */
  word: string;
  /** The halo, and the tint the picker shows it on. */
  colour: string;
}

export const STICKERS: readonly Sticker[] = [
  { id: "lgtm", word: "LGTM", colour: "#16a34a" },
  { id: "ship-it", word: "ship it", colour: "#2b5bff" },
  { id: "plus-one", word: "+1", colour: "#2b5bff" },
  { id: "nice", word: "nice", colour: "#7c3aed" },
  { id: "thanks", word: "thanks", colour: "#db2777" },
  { id: "done", word: "done", colour: "#16a34a" },
  { id: "on-it", word: "on it", colour: "#0891b2" },
  { id: "hmm", word: "hmm", colour: "#ca8a04" },
  { id: "wat", word: "wat", colour: "#ea580c" },
  { id: "oops", word: "oops", colour: "#dc2626" },
  { id: "brb", word: "brb", colour: "#64748b" },
  { id: "gg", word: "gg", colour: "#7c3aed" },
];

const CODE = /^\[\[sticker:([a-z0-9-]{1,32})\]\]$/;

/** The text a sticker is sent as. */
export function stickerCode(id: string): string {
  return `[[sticker:${id}]]`;
}

/** The sticker a message is, when its whole text is one sticker's code. */
export function stickerOf(text: string): Sticker | null {
  const id = CODE.exec(text.trim())?.[1];
  return STICKERS.find((sticker) => sticker.id === id) ?? null;
}

/** A message's text where only words fit (a reply, a notice, a title): a sticker is its word, a link to a file its name. */
export function wordsOf(text: string): string {
  return stickerOf(text)?.word ?? text.replace(/\[([^\]\n]+)\]\(plural-attachment:[A-Za-z0-9_-]+\)/g, "$1");
}

/** How wide the halo is, in cells. */
export const HALO = 2;

/**
 * The cells of a printed word. `face` says which cells the letters cover, row by row. The answer
 * has 2 for a letter's cell, 1 for a cell within `halo` cells of one (the halo, a square around
 * each letter cell, so its edge staircases with the letters), 0 for the page.
 */
export function printed(face: readonly boolean[], cols: number, rows: number, halo = HALO): Uint8Array {
  const out = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!face[y * cols + x]) continue;
      for (let dy = -halo; dy <= halo; dy++) {
        for (let dx = -halo; dx <= halo; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const at = ny * cols + nx;
          if (out[at] === 0) out[at] = 1;
        }
      }
    }
  }
  for (let at = 0; at < out.length; at++) if (face[at]) out[at] = 2;
  return out;
}
