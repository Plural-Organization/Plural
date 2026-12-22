// The walk through the workspace (lib/tour.ts): the window dims, the part a step is about stays lit with a soft
// pulse, and a card beside it says what it is for. Arrows and Enter move, Escape or "Skip tour" ends it, and
// nothing under it takes a click while it is open.
import { ArrowLeftIcon, ArrowRightIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { t } from "~/i18n";
import { clip, KEYS, place, type Box, type TourStep } from "~/lib/tour";
import { SHORTCUTS } from "~/lib/shortcuts";
import { useShortcutKeys } from "~/state/shortcuts";
import { LogoMark } from "./LogoMark";
import { Button } from "./ui/button";

const PAD = 6;
// The workspace may still be loading behind the first steps: a mark is looked for over about a second.
const TRIES = 60;

function find(step: TourStep): HTMLElement | null {
  if (step.target === null) return null;
  for (const element of document.querySelectorAll<HTMLElement>(`[data-tour="${step.target}"]`)) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && element.closest("[inert]") === null) return element;
  }
  return null;
}

/** The element as it is seen: cut to the scrolled or clipped boxes around it and to the window, then padded. */
function boxOf(element: HTMLElement): Box {
  const rect = element.getBoundingClientRect();
  const clips: Box[] = [{ top: 0, left: 0, width: window.innerWidth, height: window.innerHeight }];
  for (let parent = element.parentElement; parent !== null && parent !== document.body; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (/auto|scroll|hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) {
      const edge = parent.getBoundingClientRect();
      clips.push({ top: edge.top, left: edge.left, width: edge.width, height: edge.height });
    }
  }
  const seen = clip({ top: rect.top, left: rect.left, width: rect.width, height: rect.height }, clips);
  return { top: seen.top - PAD, left: seen.left - PAD, width: seen.width + PAD * 2, height: seen.height + PAD * 2 };
}

const same = (a: Box | null, b: Box | null) => a === b || (a !== null && b !== null && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

const two = (value: number) => String(value).padStart(2, "0");

export function Tour({ steps, onClose }: { steps: TourStep[]; onClose: (how: "done" | "skipped") => void }) {
  const keys = useShortcutKeys();
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [size, setSize] = useState({ width: 352, height: 220 });
  const card = useRef<HTMLDivElement>(null);
  // Which way the reader moves, so a step whose mark is missing is passed over in that direction.
  const heading = useRef<1 | -1>(1);
  const step = steps[index]!;
  const last = index === steps.length - 1;

  useLayoutEffect(() => {
    setTarget(null);
    setBox(null);
    if (step.target === null) return;
    let frame = 0;
    let tries = 0;
    const look = () => {
      const element = find(step);
      if (element !== null) {
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
        setTarget(element);
        setBox(boxOf(element));
        return;
      }
      tries += 1;
      if (tries < TRIES) {
        frame = requestAnimationFrame(look);
        return;
      }
      const next = index + heading.current;
      if (next >= 0 && next < steps.length) setIndex(next);
      else onClose("done");
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [index]);

  // The window moves under the tour (a panel slides, the window resizes): the light follows its element.
  useEffect(() => {
    if (target === null) return;
    let frame = 0;
    const follow = () => {
      const next = boxOf(target);
      setBox((current) => (same(current, next) ? current : next));
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  useLayoutEffect(() => {
    const rect = card.current?.getBoundingClientRect();
    if (rect === undefined) return;
    setSize((current) => (current.width === rect.width && current.height === rect.height ? current : { width: rect.width, height: rect.height }));
  });

  const go = (delta: 1 | -1) => {
    if (delta === 1 && last) {
      onClose("done");
      return;
    }
    heading.current = delta;
    setIndex((current) => Math.min(steps.length - 1, Math.max(0, current + delta)));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose("skipped");
      else if (event.key === "ArrowRight" || event.key === "Enter") go(1);
      else if (event.key === "ArrowLeft" && index > 0) go(-1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const lit = target !== null && box !== null;
  const spot = lit ? place(box, step.placement, size, { width: window.innerWidth, height: window.innerHeight }) : null;
  const shown = lit || step.target === null;

  return createPortal(
    <div className="tour">
      {lit ? <div className="tour-spot" style={{ top: box.top, left: box.left, width: box.width, height: box.height } as CSSProperties} aria-hidden /> : <div className="tour-dim" aria-hidden />}
      {shown ? (
        <div ref={card} key={step.id} role="dialog" aria-modal="true" aria-label={t(step.title)} className={lit ? "tour-card tour-pop" : "tour-card tour-center"} style={spot ?? undefined}>
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-2xs text-muted-foreground tabular-nums" aria-label={t("Step {current} of {count}", { current: String(index + 1), count: String(steps.length) })}>
              {two(index + 1)} / {two(steps.length)}
            </span>
            {last ? null : (
              <Button size="xs" variant="ghost-muted" className="-me-2" onClick={() => onClose("skipped")}>
                {t("Skip tour")} <XIcon />
              </Button>
            )}
          </div>
          {step.target === null ? (
            <div className="tour-mark" aria-hidden>
              <LogoMark className="size-7" />
            </div>
          ) : null}
          <h3 className="mt-3 text-lg font-semibold tracking-tight">{t(step.title)}</h3>
          <p className="mt-1 text-sm leading-relaxed text-pretty text-muted-foreground">{t(step.body)}</p>
          {last ? (
            <ul className="mt-4 grid grid-cols-2 gap-1.5">
              {KEYS.filter((action) => keys(action)).map((action) => (
                <li key={action} className="flex items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 py-1.5 text-xs">
                  <kbd className="rounded-md border bg-background px-1.5 py-0.5 font-sans text-2xs text-foreground">{keys(action)}</kbd>
                  <span className="min-w-0 truncate text-muted-foreground">{t(SHORTCUTS[action].label)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-5 flex items-center gap-2">
            <span className="tour-dots" aria-hidden>
              {steps.map((item, dot) => (
                <i key={item.id} data-on={dot === index} data-past={dot < index} />
              ))}
            </span>
            <span className="grow" />
            {index > 0 ? (
              <Button size="icon-sm" variant="ghost" aria-label={t("Back")} onClick={() => go(-1)}>
                <ArrowLeftIcon />
              </Button>
            ) : null}
            <Button size="sm" autoFocus onClick={() => go(1)}>
              {index === 0 ? t("Show me") : last ? t("Start working") : t("Next")}
              {last ? null : <ArrowRightIcon />}
            </Button>
          </div>
          {index === 0 ? (
            <p className="mt-3 flex items-center gap-1.5 text-2xs text-muted-foreground">
              <kbd className="rounded border px-1 font-sans">←</kbd>
              <kbd className="rounded border px-1 font-sans">→</kbd> {t("to move,")} <kbd className="rounded border px-1 font-sans">esc</kbd> {t("to skip")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
