import { useEffect, useRef, useState } from "react";

// The reveal trails the stream by about this many frames: steady on screen, yet close behind it.
const LAG_FRAMES = 8;
// A backlog this long (a tab coming back from the background, one big piece) is shown at once.
const MAX_BACKLOG = 1200;

/** How much of a text `length` long to show next frame when `shown` is on screen: a share of what
 * is still hidden, at least one character. The reveal speeds up as text piles up and eases as the
 * stream slows, so words arriving two or three at a time read as one steady flow. */
export function nextReveal(text: string, shown: number): number {
  const backlog = text.length - shown;
  if (backlog <= 0 || backlog > MAX_BACKLOG) return text.length;
  const next = shown + Math.max(1, Math.ceil(backlog / LAG_FRAMES));
  // Never split a surrogate pair: half an emoji would flash as a broken glyph.
  const code = text.charCodeAt(next - 1);
  return code >= 0xd800 && code <= 0xdbff ? next + 1 : next;
}

/** The part of a growing text to draw this frame, and whether some of it is still hidden. Text
 * there when it mounts shows whole, so a reply joined midway or read from history never replays. */
export function useSmoothText(text: string): { shown: string; revealing: boolean } {
  const [shown, setShown] = useState(text.length);
  const latest = useRef(text);
  latest.current = text;
  const behind = shown < text.length;
  useEffect(() => {
    if (!behind) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(latest.current.length);
      return;
    }
    const frame = requestAnimationFrame(() => setShown((current) => nextReveal(latest.current, current)));
    return () => cancelAnimationFrame(frame);
  }, [behind, shown]);
  return { shown: behind ? text.slice(0, shown) : text, revealing: behind };
}
