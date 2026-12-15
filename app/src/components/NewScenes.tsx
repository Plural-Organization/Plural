// Three living wallpapers taken from design.how's vault and fitted to the app: a glow that rises
// from the floor (Peak gradient), a field of dots (Dot cut) and a table of wire curves (Phase
// table). Each has a dark and a light form, and `still` holds it in place behind a chat.
import { useEffect, useRef, useState } from "react";
import { isDark, useAppearance } from "~/state/appearance";
import { DotBackdrop } from "./dot-cut/backdrop";
import { PeakGradient } from "./peak-gradient/gradient";
import { PALETTES } from "./peak-gradient/params";
import { PhaseTable } from "./phase-table/engine";
import { METALS } from "./phase-table/params";
import { prefersReducedMotion, usePause } from "./phase-table/runtime/use-pause";

/** The glow at the foot of the page: blue on dark, pastel on light, clear above the middle. */
export function PeakScene({ still }: { still: boolean }) {
  const dark = isDark(useAppearance());
  // It rises once when the page opens; a still scene, or reduced motion, is simply there.
  const instant = still || prefersReducedMotion();
  const [shown, setShown] = useState(instant);
  useEffect(() => {
    if (instant) return setShown(true);
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [instant]);
  return (
    <div className="absolute inset-x-0 bottom-0 h-3/5" style={{ opacity: dark ? 0.55 : 0.7 }}>
      <PeakGradient shown={shown} riseMs={instant ? 0 : undefined} stops={dark ? PALETTES["Mono"] : PALETTES["Candy"]} />
    </div>
  );
}

/** The dot field with its first scene, whole to the edges: the page washes it from below. */
export function DotsScene() {
  return <DotBackdrop scene={0} clear={false} />;
}

/** The curves in steel on dark, in ink on light. */
export function PhaseScene({ still }: { still: boolean }) {
  const dark = isDark(useAppearance());
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<PhaseTable | null>(null);
  const moving = useRef(!still);
  moving.current = !still;
  const running = usePause(box, (run) => (run && moving.current ? engine.current?.start() : engine.current?.stop()));

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const built = new PhaseTable(element);
    engine.current = built;
    if (!built.ok) return;
    built.setMetal(dark ? (METALS[0] ?? null) : null);
    if (still || prefersReducedMotion()) built.renderStill();
    else if (running.current) built.start();
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => built.resize(), 120);
    };
    // The scene lies under the page, so the pointer is followed on the window.
    const onMove = (event: PointerEvent) => {
      const r = element.getBoundingClientRect();
      built.setPointer(r.width ? (event.clientX - r.left) / r.width : null);
    };
    window.addEventListener("resize", onResize);
    if (!still) window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onMove);
      window.clearTimeout(timer);
      built.destroy();
      engine.current = null;
    };
  }, [dark, still, running]);

  return (
    // Faint: at full strength the wire runs through the heading and the buttons and wins.
    <div ref={box} className="absolute inset-0" style={{ opacity: dark ? 0.22 : 0.16 }}>
      <canvas ref={canvas} className="block size-full" />
    </div>
  );
}
