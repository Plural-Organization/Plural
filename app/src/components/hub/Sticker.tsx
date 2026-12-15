// One of Plural's stickers, drawn from its word: the word is written small, read back as cells,
// and each cell painted as a block, the letters light and the halo around them in the sticker's
// colour. The page shows through the rest.
import { useEffect, useRef } from "react";
import { HALO, printed, type Sticker as StickerData } from "~/lib/stickers";

/** How many cells tall a word is drawn. */
const ROWS = 15;
const MARGIN = HALO + 1;

function cellsOf(word: string): { cells: Uint8Array; cols: number; rows: number } | null {
  const probe = document.createElement("canvas").getContext("2d");
  if (!probe) return null;
  const font = `italic 800 ${ROWS}px ui-sans-serif, system-ui, sans-serif`;
  probe.font = font;
  const cols = Math.ceil(probe.measureText(word).width) + MARGIN * 2 + 2;
  const rows = ROWS + MARGIN * 2 + 2;
  const small = document.createElement("canvas");
  small.width = cols;
  small.height = rows;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.font = font;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#000";
  ctx.fillText(word, MARGIN + 1, MARGIN + ROWS - 2);
  const data = ctx.getImageData(0, 0, cols, rows).data;
  const face = Array.from({ length: cols * rows }, (_, at) => data[at * 4 + 3]! > 110);
  return { cells: printed(face, cols, rows), cols, rows };
}

export function Sticker({ sticker, height = 96, className }: { sticker: StickerData; height?: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const drawn = cellsOf(sticker.word);
    if (!element || !drawn) return;
    const { cells, cols, rows } = drawn;
    // Whole pixels for each cell, so the blocks have hard edges on any screen.
    const cell = Math.max(1, Math.round((height * Math.min(2, window.devicePixelRatio || 1)) / rows));
    element.width = cols * cell;
    element.height = rows * cell;
    const ctx = element.getContext("2d");
    if (!ctx) return;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const kind = cells[y * cols + x];
        if (kind === 0) continue;
        ctx.fillStyle = kind === 2 ? "#ffffff" : sticker.colour;
        ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
  }, [sticker, height]);
  return <canvas ref={canvas} role="img" aria-label={sticker.word} className={className} style={{ height, width: "auto", imageRendering: "pixelated" }} />;
}
