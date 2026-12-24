import { useEffect, useRef, useState } from "react";
import { pastHidden } from "~/lib/markdown";

// A model's text does not arrive evenly. Claude Opus sends about 200 characters at once and then nothing
// for half a second; Sonnet sends a word or two every 35 ms. The reveal keeps a small reserve of text, as
// deep as the pauses it has seen, and writes from it at a speed that changes slowly. All of it is counted
// in seconds, not frames, so a 120 Hz screen shows what a 60 Hz one does.

/** How far behind the stream the reveal runs, in seconds: no less, and no more, than this. */
const MIN_LAG = 0.25;
const MAX_LAG = 0.9;
// The reserve against the longest usual pause: a little over it, so the text does not run dry before the next piece.
const LAG_PER_PAUSE = 1.25;
// The pause expected before any was seen.
const FIRST_PAUSE = 0.3;
// A silence longer than this is the model thinking, not the rhythm of its writing.
const LONGEST_PAUSE = 1;
// How long, in seconds of stream, a pause is remembered.
const MEMORY = 3;
// The slowest it writes, in characters a second, so the last few letters do not crawl.
const SLOWEST = 30;
// Once the reply is whole, the rest is written within about this many seconds.
const LAST = 0.35;
// No frame for this long means nobody was looking (a window in the background): the text is shown at once.
const AWAY = 1;
// A backlog no reading pace fits (a long reply that came in one piece) is shown at once too.
const MAX_BACKLOG = 6000;
// A reply still being written that is this short when it first shows has only begun: it is written out from its
// start. A longer one was joined midway, and shows whole.
const JUST_BEGUN = 240;

/** The pace of one reply: told what has arrived and when, it says how much to show. Times are in seconds. */
export class Pace {
  private at: number;
  private speed = 0;
  private pause = FIRST_PAUSE;
  private arrivedAt: number;
  private ending: number | null = null;
  private position: number;

  constructor(private length: number, shown: number, now: number) {
    this.position = shown;
    this.at = now;
    this.arrivedAt = now;
  }

  /** The text is `length` long now. */
  arrived(length: number, now: number): void {
    if (length === this.length) return;
    // With nothing left to write the clock stood still: the time since then is not a frame.
    if (this.position >= this.length) this.at = now;
    const pause = Math.min(now - this.arrivedAt, LONGEST_PAUSE);
    this.pause = pause > this.pause ? pause : this.pause + (pause - this.pause) * (1 - Math.exp(-pause / MEMORY));
    this.arrivedAt = now;
    this.length = length;
  }

  /** The reply is whole: what is left is written out at no less than the speed that ends it soon. */
  finished(): void {
    this.ending ??= Math.max(0, this.length - this.position) / LAST;
  }

  /** Go on from `position`: what lies before it needs no writing out. */
  skip(position: number): void {
    this.position = Math.max(this.position, position);
  }

  /** How many characters to show at `now`. */
  shown(now: number): number {
    const passed = now - this.at;
    this.at = now;
    const behind = this.length - this.position;
    if (behind <= 0 || behind > MAX_BACKLOG || passed > AWAY) {
      this.position = this.length;
      return this.length;
    }
    if (passed <= 0) return Math.floor(this.position);
    // Two steps of smoothing: the speed wanted follows the reserve, and the speed follows the speed wanted. At a
    // quarter of the lag the second one settles as fast as it can without swinging past.
    const lag = Math.min(MAX_LAG, Math.max(MIN_LAG, this.pause * LAG_PER_PAUSE));
    this.speed += (behind / lag - this.speed) * (1 - Math.exp(-passed / (lag / 4)));
    const speed = Math.max(this.speed, SLOWEST, this.ending ?? 0);
    this.position = Math.min(this.length, this.position + speed * passed);
    return Math.floor(this.position);
  }
}

/** `text` up to `end`, without splitting a surrogate pair: half an emoji would flash as a broken glyph. */
export function cutAt(text: string, end: number): string {
  const code = text.charCodeAt(end - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end);
}

const seconds = (): number => performance.now() / 1000;

/** The part of a growing text to draw now, and whether some of it is still hidden. A reply joined midway or
 * read from history shows whole and never replays. */
export function useSmoothText(text: string, streaming: boolean): { shown: string; revealing: boolean } {
  const [shown, setShown] = useState(() => (streaming && text.length <= JUST_BEGUN ? 0 : text.length));
  const pace = useRef<Pace | null>(null);
  const latest = useRef(text);
  latest.current = text;
  const behind = shown < text.length;
  useEffect(() => {
    pace.current ??= new Pace(text.length, shown, seconds());
    pace.current.arrived(text.length, seconds());
    if (!streaming) pace.current.finished();
  }, [text.length, streaming]);
  useEffect(() => {
    if (!behind) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text.length);
      return;
    }
    // One loop for as long as something is hidden: a frame that adds no letter must not end it.
    let frame = requestAnimationFrame(function draw() {
      const next = pastHidden(latest.current, pace.current?.shown(seconds()) ?? Infinity);
      pace.current?.skip(next);
      setShown(next);
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [behind]);
  return { shown: behind ? cutAt(text, shown) : text, revealing: behind };
}
