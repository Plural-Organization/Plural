import { ArrowDownIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";

// How close to the end still counts as being at it.
const NEAR_PX = 80;
// Growth up to this glides instead of jumping: a few lines, a code block's frame, a tool row. While the end only
// moves away, `onScroll` does not read it as the reader leaving.
const GLIDE_PX = 240;
// How fast a glide closes the way left, in seconds. By the clock, so a 120 Hz screen glides as a 60 Hz one does.
const GLIDE_S = 0.07;
// The feed goes up by the reader's hand within this long of the wheel, a touch or a key.
const HAND_MS = 1_000;
const KEYS_UP = new Set(["ArrowUp", "PageUp", "Home", " "]);

export interface FollowEnd {
  /** Whether the reader is at the end; the feed follows it only then. */
  pinned: RefObject<boolean>;
  /** Messages that came while the reader was further up. */
  unseen: number;
  /** The reader is far enough up to be offered the way down. */
  away: boolean;
  onScroll: () => void;
  toEnd: (smooth?: boolean) => void;
}

/**
 * A feed read from its end, as in a messenger: it stays at the end while the reader is there, as
 * messages come and as they lay out (pictures, code); the reader's own message brings them back to
 * it; while they read further up, what comes is counted for a button that takes them down.
 * `last` is the newest item, `mine` the newest one of the reader's own: the agent may have answered it
 * by the time both are drawn. `reset` names what is shown (a thread, a room): another one starts at its end.
 */
export function useFollowEnd(box: RefObject<HTMLElement | null>, last: string | null, mine: string | null, reset: unknown): FollowEnd {
  const pinned = useRef(true);
  // A smooth way down is under way: what it passes on the way is not the reader leaving the end.
  const chasing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastId = useRef<string | null>(null);
  const mineId = useRef<string | null>(null);
  const top = useRef(0);
  /** When the reader last moved the feed; Infinity while they hold it (the scrollbar, a selection). */
  const hand = useRef(-Infinity);
  const [unseen, setUnseen] = useState(0);
  const [away, setAway] = useState(false);

  const toEnd = useCallback(
    (smooth = false) => {
      const element = box.current;
      if (element === null) return;
      pinned.current = true;
      setUnseen(0);
      setAway(false);
      if (chasing.current !== null) clearTimeout(chasing.current);
      chasing.current = null;
      element.scrollTo({ top: element.scrollHeight, behavior: smooth ? "smooth" : "auto" });
      if (!smooth) return;
      // shortcut: a fixed wait for the glide to end; use the `scrollend` event once every browser has it.
      chasing.current = setTimeout(() => {
        chasing.current = null;
        if (pinned.current) element.scrollTop = element.scrollHeight;
      }, 700);
    },
    [box],
  );

  const onScroll = useCallback(() => {
    const element = box.current;
    if (element === null) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_PX;
    const up = element.scrollTop < top.current;
    top.current = element.scrollTop;
    if (chasing.current !== null && !near) return;
    // Laid out anew (a narrower chat is a longer one), the end moves away from the reader: they did not leave it.
    // Nor when the message box shrank and a long message or a card came at once: the browser moves the feed up itself.
    if (pinned.current && !near && (!up || performance.now() - hand.current > HAND_MS)) return;
    pinned.current = near;
    setAway(!near);
    if (near) setUnseen(0);
  }, [box]);

  useLayoutEffect(() => {
    pinned.current = true;
    lastId.current = null;
    setUnseen(0);
    setAway(false);
  }, [reset]);

  useLayoutEffect(() => {
    const sent = mine !== null && mine !== mineId.current;
    mineId.current = mine;
    if (last === null || last === lastId.current) return;
    const first = lastId.current === null;
    lastId.current = last;
    if (first) toEnd();
    // At the end already: the observer below glides down to what came, and jumps when it is long.
    else if (pinned.current) setUnseen(0);
    else if (sent) toEnd(true);
    else setUnseen((count) => count + 1);
  }, [last, mine]);

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const moved = () => void (hand.current = performance.now());
    const held = () => void (hand.current = Infinity);
    const letGo = () => hand.current === Infinity && moved();
    const key = (event: KeyboardEvent) => KEYS_UP.has(event.key) && moved();
    const listening = new AbortController();
    const how = { passive: true, signal: listening.signal };
    element.addEventListener("wheel", moved, how);
    element.addEventListener("touchmove", moved, how);
    element.addEventListener("pointerdown", held, how);
    for (const name of ["pointerup", "pointercancel", "blur"]) window.addEventListener(name, letGo, how);
    window.addEventListener("keydown", key, how);
    return () => listening.abort();
  }, [box, reset]);

  // The feed grows with nothing new in it too: when it is shown (a hidden one cannot scroll) and as
  // what is in it lays out.
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    // A few lines more (a reply being written) glide down over a few frames; more than that (a picture,
    // a long message) jumps, so the end never drifts out of reach.
    let glide: number | null = null;
    let before = 0;
    const step = () => {
      const now = performance.now();
      const passed = glide === null ? 1 / 60 : (now - before) / 1000;
      before = now;
      glide = null;
      if (!pinned.current) return;
      const gap = element.scrollHeight - element.clientHeight - element.scrollTop;
      if (gap <= 1) return;
      element.scrollTop += gap > GLIDE_PX ? gap : Math.max(1, Math.ceil(gap * (1 - Math.exp(-passed / GLIDE_S))));
      glide = requestAnimationFrame(step);
    };
    const follow = new ResizeObserver(() => {
      if (pinned.current && glide === null) step();
    });
    follow.observe(element);
    for (const child of element.children) follow.observe(child);
    return () => {
      follow.disconnect();
      if (glide !== null) cancelAnimationFrame(glide);
    };
  }, [box, reset]);

  return { pinned, unseen, away, onScroll, toEnd };
}

/** The way back down, over the end of a feed the reader has scrolled up in. */
export function ToEnd({ follow, className }: { follow: FollowEnd; className?: string }) {
  if (!follow.away && follow.unseen === 0) return null;
  return (
    <button
      type="button"
      onClick={() => follow.toEnd(true)}
      className={cn(
        "dropdown-glass absolute bottom-3 left-1/2 z-20 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full px-3 text-xs font-medium shadow-lg outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        follow.unseen > 0 ? "text-foreground" : "text-muted-foreground",
        className,
      )}
      aria-label={follow.unseen > 0 ? t("New messages") : t("To the latest")}
    >
      <ArrowDownIcon className="size-3.5" />
      {follow.unseen > 0 ? (
        <>
          {t("New messages")}
          <span className="rounded-full bg-primary px-1.5 text-2xs font-semibold tabular-nums text-primary-foreground">{follow.unseen}</span>
        </>
      ) : null}
    </button>
  );
}
