// A lesson shown on the app itself (lib/lessons.ts): the real button is ringed and a small card beside it says what
// it is for. Nothing is covered or held: the person can press the button, type, or do something else meanwhile.
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "~/i18n";
import { afterWait, type Lesson, type LessonStep, type Place, type Wait } from "~/lib/lessons";
import { clip, place, type Box, type Side } from "~/lib/tour";
import { Button } from "./ui/button";

const PAD = 6;
const EVERY_MS = 200;

export interface LessonEnd {
  /** The last step was reached with its button on the screen. */
  done: boolean;
  then: "close" | "list" | "next";
}
const CLOSED: LessonEnd = { done: false, then: "close" };

/** What a step is drawn over: the window, or the sheet of settings when its button is there. */
interface Spot {
  sheet: HTMLElement | null;
  /** What is ringed; null while there is nothing to point at. */
  box: Box | null;
  side: Side;
  /** Said instead of the step while its own button is missing; null once it is there. */
  wait: Wait | null;
  /** The step's own button is seen. */
  reached: boolean;
  view: { width: number; height: number };
}

function find(mark: string, within: ParentNode): HTMLElement | null {
  for (const element of within.querySelectorAll<HTMLElement>(`[data-tour="${mark}"]`)) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && element.closest("[inert]") === null) return element;
  }
  return null;
}

/** The step's button, or while it is missing the first thing in sight that leads to it. */
function target(step: LessonStep, within: HTMLElement): { element: HTMLElement | null; side: Side; wait: Wait | null } {
  const own = find(step.mark, within);
  if (own !== null) return { element: own, side: step.side, wait: null };
  for (const wait of step.wait ?? []) {
    for (const way of wait.at) {
      const element = find(way.mark, within);
      if (element !== null && !covered(element, within)) return { element, side: way.side, wait };
    }
  }
  return { element: null, side: step.side, wait: step.wait?.at(-1) ?? null };
}

const plain = (rect: DOMRect): Box => ({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });

/** The element as it is seen: cut to the scrolled or clipped boxes around it and to the window. */
function seenOf(element: HTMLElement): Box | null {
  const clips: Box[] = [{ top: 0, left: 0, width: window.innerWidth, height: window.innerHeight }];
  for (let parent = element.parentElement; parent !== null && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (/auto|scroll|hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) clips.push(plain(parent.getBoundingClientRect()));
  }
  const seen = clip(plain(element.getBoundingClientRect()), clips);
  return seen.width === 0 || seen.height === 0 ? null : seen;
}

/** Whether it is in a notice that floats in a corner of the window for a moment. */
function floats(element: Element | null): boolean {
  for (let at = element; at !== null; at = at.parentElement) if (getComputedStyle(at).position === "fixed") return true;
  return false;
}

/** Something of the app lies over it, such as the details over the chat in a narrow window. Menus, hints and notices do not count. */
function covered(element: HTMLElement, within: HTMLElement): boolean {
  const seen = seenOf(element);
  if (seen === null) return false;
  return [0.1, 0.5, 0.9].some((part) => {
    const hit = document.elementFromPoint(seen.left + seen.width * part, seen.top + seen.height / 2);
    if (hit === null || !within.contains(hit) || hit.contains(element) || element.contains(hit) || (within.id === "root" && floats(hit))) return false;
    // A layer over it is taller than it is; what is not is a part of the same row, such as its time or its menu.
    let layer: Element = hit;
    while (layer.parentElement !== null && !layer.parentElement.contains(element)) layer = layer.parentElement;
    return layer.getBoundingClientRect().height > seen.height + 1;
  });
}

function boxOf(element: HTMLElement): Box | null {
  const seen = seenOf(element);
  if (seen === null) return null;
  // The ring stays whole at the edge of the window.
  return clip({ top: seen.top - PAD, left: seen.left - PAD, width: seen.width + PAD * 2, height: seen.height + PAD * 2 }, [{ top: 3, left: 3, width: window.innerWidth - 6, height: window.innerHeight - 6 }]);
}

const same = (a: Spot | null, b: Spot | null) => a === b || (a !== null && b !== null && a.sheet === b.sheet && JSON.stringify([a.box, a.view, a.side, a.wait, a.reached]) === JSON.stringify([b.box, b.view, b.side, b.wait, b.reached]));

export function Guide({ lesson, number, count, more, session, onPlace, onEnd }: {
  lesson: Lesson;
  /** Which of all the lessons it is. */
  number: number;
  count: number;
  /** Another lesson follows this one. */
  more: boolean;
  /** The session on the screen. */
  session: string | null;
  /** Opens where the step's button is. */
  onPlace: (place: Place) => void;
  onEnd: (end: LessonEnd) => void;
}) {
  const [index, setIndex] = useState(0);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [size, setSize] = useState({ width: 340, height: 200 });
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = lesson.steps[index]!;
  const last = index === lesson.steps.length - 1;
  const inSettings = step.at === "plans";
  const shown = useRef<{ element: HTMLElement | null; sheet: boolean }>({ element: null, sheet: false });
  /** The step whose own button was in sight since it began. */
  const opener = useRef(-1);
  const end = useRef(onEnd);
  end.current = onEnd;

  const measure = useCallback(() => {
    const dialogs = document.querySelectorAll<HTMLElement>('[data-slot="dialog-sheet"], [data-slot="dialog-popup"]');
    const top = dialogs[dialogs.length - 1] ?? null;
    const settings = top?.classList.contains("settings-panel") === true;
    if (inSettings && settings) shown.current.sheet = true;
    // The settings were closed in the middle of a step about them: so is the lesson.
    if (inSettings && shown.current.sheet && top === null) return end.current(CLOSED);
    // Another window is open over the step's place: the card waits for it to close.
    if (inSettings ? !settings : top !== null) return setSpot(null);
    const within = top ?? document.getElementById("root")!;
    const { element, side, wait } = target(step, within);
    // Its button was pressed, and what the next step is about is there.
    const following = lesson.steps[index + 1];
    if (step.opens === true && opener.current === index && following !== undefined && find(following.mark, within) !== null) return setIndex(index + 1);
    if (element !== null && shown.current.element !== element) {
      shown.current.element = element;
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    // The person opened something over it: the card waits as it does for a window.
    if (element !== null && wait === null && covered(element, within)) return setSpot(null);
    if (wait === null) opener.current = index;
    const sheet = inSettings ? top : null;
    const edge = sheet?.getBoundingClientRect();
    const from = sheet === null || edge === undefined ? { top: 0, left: 0 } : { top: edge.top + sheet.clientTop, left: edge.left + sheet.clientLeft };
    const box = element === null ? null : boxOf(element);
    const spot: Spot = {
      sheet,
      side,
      wait,
      reached: wait === null && box !== null,
      box: box === null ? null : { ...box, top: box.top - from.top, left: box.left - from.left },
      view: sheet === null ? { width: window.innerWidth, height: window.innerHeight } : { width: sheet.clientWidth, height: sheet.clientHeight },
    };
    setSpot((current) => (same(current, spot) ? current : spot));
  }, [lesson, index]);

  useEffect(() => {
    shown.current.sheet = false;
    opener.current = -1;
    onPlace(step.at);
  }, [index]);

  useEffect(() => {
    measure();
    const timer = setInterval(measure, EVERY_MS);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      clearInterval(timer);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  useLayoutEffect(() => {
    if (card.current === null) return;
    const { offsetWidth: width, offsetHeight: height } = card.current;
    setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
  });

  // The keyboard goes with the card only where the person pressed for it: a lesson begun, or a step passed.
  const [moved, setMoved] = useState(0);
  const visible = spot !== null;
  const focused = useRef(-1);
  useEffect(() => {
    if (!visible || focused.current === moved) return;
    focused.current = moved;
    next.current?.focus({ preventScroll: true });
  }, [visible, moved, spot?.sheet]);
  const go = (to: number) => {
    setIndex(to);
    setMoved((count) => count + 1);
  };

  // The button of a new session was pressed: on to what is done in it. The keyboard stays in the session.
  const before = useRef(session);
  useEffect(() => {
    if (before.current === session) return;
    before.current = session;
    if (session !== null && step.mark === "new" && !last) setIndex(index + 1);
  }, [session]);

  if (spot === null) return null;
  const { box, view, sheet, side, wait, reached } = spot;
  // While the step's button is missing the card asks for what leads to it, and the only way past it is to skip.
  const skipTo = wait === null ? null : afterWait(lesson.steps, index, wait);
  const ending = wait === null ? last : skipTo === null;
  const forward = () => (ending ? onEnd({ done: reached, then: more ? "next" : "close" }) : go(skipTo ?? index + 1));
  // With nothing to point at, it stands at the bottom, in the middle.
  const at = box === null ? { left: Math.max(12, (view.width - size.width) / 2), top: Math.max(12, view.height - size.height - 24) } : place(box, side, size, view);
  return createPortal(
    <div className="guide" data-in-sheet={sheet !== null || undefined}>
      {box !== null ? <div className="guide-ring" style={box} aria-hidden /> : null}
      <div
        ref={card}
        role="dialog"
        aria-label={t(lesson.title)}
        className="guide-card no-drag"
        style={at}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          onEnd(CLOSED);
        }}
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-muted-foreground">{t(lesson.title)}</p>
            <p className="mt-0.5 text-2xs text-muted-foreground tabular-nums">
              {t("Lesson {number} of {count}", { number, count })}
              {lesson.steps.length > 1 ? ` · ${t("Step {step} of {count}", { step: index + 1, count: lesson.steps.length })}` : null}
            </p>
          </div>
          <Button size="icon-xs" variant="ghost-muted" className="-me-1.5 -mt-1 phone:size-9" aria-label={t("Close the lesson")} onClick={() => onEnd(CLOSED)}>
            <XIcon />
          </Button>
        </div>
        <div aria-live="polite">
          <h3 className="mt-2.5 text-base font-semibold tracking-tight text-balance">{t(wait?.title ?? step.title)}</h3>
          <p className="mt-1 text-sm leading-relaxed text-pretty text-muted-foreground">{t(wait?.text ?? step.text)}</p>
        </div>
        <div className="mt-4 flex items-center gap-1.5">
          {index > 0 ? (
            <Button size="sm" variant="ghost" className="-ms-2" onClick={() => go(index - 1)}>
              <ArrowLeftIcon /> {t("Back")}
            </Button>
          ) : null}
          <span className="grow" />
          {ending && !more ? (
            <Button size="sm" variant="ghost" onClick={() => onEnd({ done: reached, then: "list" })}>
              {t("All lessons")}
            </Button>
          ) : null}
          <Button ref={next} size="sm" variant={wait === null ? "default" : "outline"} onClick={forward}>
            {ending && !more && reached ? <CheckIcon /> : null}
            {wait !== null ? t("Skip") : !ending ? t("Next") : more ? t("Next lesson") : reached ? t("Done") : t("Close")}
            {!ending || more ? <ArrowRightIcon /> : null}
          </Button>
        </div>
      </div>
    </div>,
    sheet ?? document.body,
  );
}
