// Two living wallpapers taken from design.how's vault and fitted to the app: a field of dots (Dot
// cut) and a table of wire curves (Phase table). Each has a dark and a light form, and `still`
// holds it in place behind a chat.
import { useEffect, useRef } from "react";
import { isDark, useAppearance } from "~/state/appearance";
import { DotBackdrop } from "./dot-cut/backdrop";
import { PhaseTable } from "./phase-table/engine";
import { METALS } from "./phase-table/params";
import { prefersReducedMotion, usePause } from "./phase-table/runtime/use-pause";

/** The dot field with its first scene, whole to the edges: the page washes it from below. */
export function DotsScene({ still }: { still: boolean }) {
  return <DotBackdrop scene={0} clear={false} still={still} />;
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
    // The column changes width with the side panes too, not only with the window.
    const sized = new ResizeObserver(onResize);
    sized.observe(element);
    if (!still) window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      sized.disconnect();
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
