// What the first-run screens are drawn with: the scene behind them, the two columns, the glass a thing is
// shown on, and the faces and numbered marks in the examples.
import { ArrowRightIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "~/lib/utils";
import { LiveScene } from "../../LiveScene";
import { Spinner } from "../../ui/spinner";

export type Mood = "night" | "solo" | "team" | "plan";
const MOODS: Mood[] = ["night", "solo", "team", "plan"];

/** One moving scene for every screen; a chapter changes only the colour of its sky. */
export function Scene({ mood }: { mood: Mood }) {
  return (
    <div className="onb-scene absolute inset-0 -z-10 overflow-hidden" aria-hidden>
      {MOODS.map((item) => (
        <div key={item} className="onb-sky" data-mood={item} data-on={item === mood || undefined} />
      ))}
      <LiveScene kind="aero" />
    </div>
  );
}

export function MainButton({ busy = false, arrow = true, className, children, ...props }: ComponentProps<"button"> & { busy?: boolean; arrow?: boolean }) {
  return (
    <button type="button" {...props} disabled={props.disabled || busy} aria-busy={busy || undefined} className={cn("onb-main no-drag", className)}>
      {busy ? <Spinner size="sm" /> : null}
      <span className="min-w-0">{children}</span>
      {arrow && !busy ? <ArrowRightIcon className="size-4 shrink-0" aria-hidden /> : null}
    </button>
  );
}

export function QuietButton({ className, line = false, ...props }: ComponentProps<"button"> & { line?: boolean }) {
  return <button type="button" {...props} className={cn("onb-quiet no-drag", line && "onb-line", className)} />;
}

export function Glass({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div {...props} className={cn("onb-glass min-w-0", className)}>
      {children}
    </div>
  );
}

/** Words and what to press on one side, the thing they are about on the other; one under the other when narrow. */
export function Split({ title, text, children, actions, note, aside, wide = false }: {
  title: ReactNode;
  text: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  note?: ReactNode;
  aside: ReactNode;
  /** The thing on the other side runs off the edge of the window. */
  wide?: boolean;
}) {
  return (
    <div className={cn("onb-split", wide && "onb-split-wide")}>
      <div className="flex min-w-0 flex-col gap-5">
        <h1 className="onb-title">{title}</h1>
        <p className="onb-text">{text}</p>
        {children}
        {actions ? <div className="mt-2 flex flex-wrap items-center gap-x-1 gap-y-2">{actions}</div> : null}
        {note ? <p className="text-[13px] leading-relaxed text-white/75 text-pretty">{note}</p> : null}
      </div>
      <div className="min-w-0">{aside}</div>
    </div>
  );
}

const FACES: Record<string, string> = { A: "#f3b49b", L: "#a9c1ff", M: "#b5e6c0", T: "#e0c2ff", K: "#ffdc8f", R: "#c5edf7", D: "#ffb9d2", V: "#cfd5e2", O: "#d8ec9f", E: "#ffc9a3" };
export const CREW = Object.keys(FACES);

/** A person in an example, by a letter. */
export function Face({ letter, size = 32, className }: { letter: string; size?: number; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-bold text-[#0b0c0f]", className)} style={{ width: size, height: size, fontSize: size * 0.42, background: FACES[letter] ?? "#fff" }}>
      {letter}
    </span>
  );
}

export function Faces({ letters, size = 28 }: { letters: string; size?: number }) {
  return (
    <span className="flex shrink-0">
      {[...letters].map((letter, index) => (
        <Face key={letter} letter={letter} size={size} className={cn("ring-2 ring-[#0c1118]", index > 0 && "-ms-2")} />
      ))}
    </span>
  );
}

export function Pin({ children }: { children: ReactNode }) {
  return <span className="onb-pin">{children}</span>;
}

export interface Place {
  title: string;
  note: string;
}

/** The numbered words beside a picture; pointing at one lights its part there. */
export function Places({ places, at, onAt }: { places: Place[]; at: number | null; onAt: (at: number | null) => void }) {
  return (
    <ol className="-mx-3 flex flex-col">
      {places.map((place, index) => (
        <li key={place.title} onPointerEnter={() => onAt(index)} onPointerLeave={() => onAt(null)} className={cn("flex gap-3.5 rounded-2xl px-3 py-2.5 transition-colors duration-200", at === index && "bg-white/10")}>
          <Pin>{index + 1}</Pin>
          <span className="flex min-w-0 flex-col gap-0.5 pt-0.5">
            <span className="text-base font-semibold">{place.title}</span>
            <span className="text-sm leading-snug text-white/80 text-pretty">{place.note}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A part of a picture that has a number: ringed, brighter while its words are pointed at. */
export function Spot({ index, at, className, children }: { index: number; at: number | null; className?: string; children: ReactNode }) {
  return (
    <div className={cn("onb-spot", className)} data-on={at === index || undefined} data-dim={(at !== null && at !== index) || undefined}>
      {children}
    </div>
  );
}
