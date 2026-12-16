// The dot field (Dot cut, https://design.how/vault/dot-cut) as the backdrop of setup. It fills its
// parent, holds one scene for each step and changes to the step's scene by that scene's own
// transition, so the whole screen answers a press of Continue. The pointer rubs dots away.
import "./fonts.css";
import { useEffect, useRef } from "react";
import { isDark, useAppearance } from "~/state/appearance";
import { DotCut } from "./engine";
import { FONT_VAR } from "./scenes";
import { prefersReducedMotion, usePause } from "./runtime/use-pause";

// The middle of the screen is where the step's text is: the dots thin out to nothing there and are
// whole at the edges, so the field frames the text and is never under it.
const CLEAR_MIDDLE = "radial-gradient(ellipse 46% 52% at 50% 52%, transparent 0%, transparent 52%, black 100%)";

export function DotBackdrop({ scene, className, clear = true, still = false }: { scene: number; className?: string; clear?: boolean; /** The pointer moves nothing: behind a chat it is a picture. */ still?: boolean }) {
  // The field is drawn for a dark page. On a light one the same picture is turned over: near-black
  // becomes near-white and the dots a step darker than it, with their hue kept.
  const dark = isDark(useAppearance());
  const box = useRef<HTMLDivElement>(null);
  const engine = useRef<DotCut | null>(null);
  const wanted = useRef(scene);
  const running = usePause(box, (run) => (run ? engine.current?.start() : engine.current?.stop()));

  useEffect(() => {
    const host = box.current;
    if (!host) return;
    const probe = document.createElement("span");
    probe.style.cssText = `position:absolute;visibility:hidden;font-family:var(${FONT_VAR})`;
    document.body.appendChild(probe);
    const family = getComputedStyle(probe).fontFamily || "sans-serif";
    probe.remove();
    const built = new DotCut(host, family);
    engine.current = built;
    if (built.ok) {
      built.show(wanted.current);
      if (prefersReducedMotion()) built.renderStill();
      else if (running.current) built.start();
    }
    // The field lies under the page, so the pointer is followed on the window, not on the field.
    const fine = window.matchMedia("(pointer: fine)").matches && !still;
    const onMove = (event: PointerEvent) => {
      if (prefersReducedMotion()) return;
      const r = host.getBoundingClientRect();
      built.setPointer(built.toCell(event.clientX - r.left, event.clientY - r.top));
    };
    const onLeave = () => built.setPointer(null);
    if (fine) {
      window.addEventListener("pointermove", onMove, { passive: true });
      document.addEventListener("pointerleave", onLeave);
    }
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      built.destroy();
      engine.current = null;
    };
  }, [running, still]);

  useEffect(() => {
    wanted.current = scene;
    const current = engine.current;
    if (!current?.ok) return;
    current.show(scene);
    if (prefersReducedMotion()) current.renderStill();
  }, [scene]);

  return <div ref={box} aria-hidden className={className} style={{ position: "absolute", inset: 0, zIndex: clear ? -1 : undefined, overflow: "hidden", pointerEvents: "none", filter: dark ? undefined : "invert(1) hue-rotate(180deg)", ...(clear ? { maskImage: CLEAR_MIDDLE, WebkitMaskImage: CLEAR_MIDDLE } : {}) }} />;
}
