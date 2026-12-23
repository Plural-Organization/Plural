// A lesson shown on the app itself (lib/lessons.ts): the real button is ringed and a small card beside it says what
// it is for. Nothing is covered or held: the person can press the button, type, or do something else meanwhile.
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "~/i18n";
import type { Lesson, Place } from "~/lib/lessons";
import { clip, place, type Box } from "~/lib/tour";
import { Button } from "./ui/button";

const PAD = 6;
const EVERY_MS = 200;
const CLOSED = { done: false, lessons: false };

/** What a step is drawn over: the window, or the sheet of settings when its button is there. */
interface Spot {
  sheet: HTMLElement | null;
  /** Null while the button is not on the screen. */
  box: Box | null;
  view: { width: number; height: number };
}

function find(mark: string, within: ParentNode): HTMLElement | null {
  for (const element of within.querySelectorAll<HTMLElement>(`[data-tour="${mark}"]`)) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && element.closest("[inert]") === null) return element;
  }
  return null;
}

const plain = (rect: DOMRect): Box => ({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });

/** The element as it is seen: cut to the scrolled or clipped boxes around it and to the window, then padded. */
function boxOf(element: HTMLElement): Box | null {
  const clips: Box[] = [{ top: 0, left: 0, width: window.innerWidth, height: window.innerHeight }];
  for (let parent = element.parentElement; parent !== null && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (/auto|scroll|hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) clips.push(plain(parent.getBoundingClientRect()));
  }
  const seen = clip(plain(element.getBoundingClientRect()), clips);
  if (seen.width === 0 || seen.height === 0) return null;
  // The ring stays whole at the edge of the window.
  return clip({ top: seen.top - PAD, left: seen.left - PAD, width: seen.width + PAD * 2, height: seen.height + PAD * 2 }, [{ top: 3, left: 3, width: window.innerWidth - 6, height: window.innerHeight - 6 }]);
}

const same = (a: Spot | null, b: Spot | null) => a === b || (a !== null && b !== null && a.sheet === b.sheet && JSON.stringify([a.box, a.view]) === JSON.stringify([b.box, b.view]));

export function Guide({ lesson, onPlace, onEnd }: {
  lesson: Lesson;
  /** Opens where the step's button is. */
  onPlace: (place: Place) => void;
  /** `done` only at the last step, with its button on the screen; `lessons` asks for the list of lessons. */
  onEnd: (end: { done: boolean; lessons: boolean }) => void;
}) {
  const [index, setIndex] = useState(0);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [size, setSize] = useState({ width: 340, height: 200 });
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const step = lesson.steps[index]!;
  const last = index === lesson.steps.length - 1;
  const inSettings = step.at === "plans";
  const shown = useRef({ step: -1, sheet: false });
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
    const element = find(step.mark, top ?? document);
    if (element !== null && shown.current.step !== index) {
      shown.current.step = index;
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const sheet = inSettings ? top : null;
    const edge = sheet?.getBoundingClientRect();
    const from = sheet === null || edge === undefined ? { top: 0, left: 0 } : { top: edge.top + sheet.clientTop, left: edge.left + sheet.clientLeft };
    const box = element === null ? null : boxOf(element);
    const spot: Spot = {
      sheet,
      box: box === null ? null : { ...box, top: box.top - from.top, left: box.left - from.left },
      view: sheet === null ? { width: window.innerWidth, height: window.innerHeight } : { width: sheet.clientWidth, height: sheet.clientHeight },
    };
    setSpot((current) => (same(current, spot) ? current : spot));
  }, [index, inSettings, step.mark]);

  useEffect(() => {
    shown.current.sheet = false;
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

  if (spot === null) return null;
  const { box, view, sheet } = spot;
  // A lesson that had nothing to show at its end was not learned, so it is closed, not ticked.
  const done = last && box !== null;
  // With nothing to point at, it stands at the bottom, in the middle, and says how to get there.
  const at = box === null ? { left: Math.max(12, (view.width - size.width) / 2), top: Math.max(12, view.height - size.height - 24) } : place(box, step.side, size, view);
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
            {lesson.steps.length > 1 ? <p className="mt-0.5 text-2xs text-muted-foreground tabular-nums">{t("Step {step} of {count}", { step: index + 1, count: lesson.steps.length })}</p> : null}
          </div>
          <Button size="icon-xs" variant="ghost-muted" className="-me-1.5 -mt-1 phone:size-9" aria-label={t("Close the lesson")} onClick={() => onEnd(CLOSED)}>
            <XIcon />
          </Button>
        </div>
        <div aria-live="polite">
          <h3 className="mt-2.5 text-base font-semibold tracking-tight text-balance">{t(step.title)}</h3>
          <p className="mt-1 text-sm leading-relaxed text-pretty text-muted-foreground">{t(box === null && step.wait !== undefined ? step.wait : step.text)}</p>
        </div>
        <div className="mt-4 flex items-center gap-1.5">
          {index > 0 ? (
            <Button size="sm" variant="ghost" className="-ms-2" onClick={() => go(index - 1)}>
              <ArrowLeftIcon /> {t("Back")}
            </Button>
          ) : null}
          <span className="grow" />
          {last ? (
            <Button size="sm" variant="ghost" onClick={() => onEnd({ done, lessons: true })}>
              {t("All lessons")}
            </Button>
          ) : null}
          <Button ref={next} size="sm" onClick={() => (last ? onEnd({ done, lessons: false }) : go(index + 1))}>
            {done ? <CheckIcon /> : null}
            {done ? t("Done") : last ? t("Close") : t("Next")}
            {last ? null : <ArrowRightIcon />}
          </Button>
        </div>
      </div>
    </div>,
    sheet ?? document.body,
  );
}
