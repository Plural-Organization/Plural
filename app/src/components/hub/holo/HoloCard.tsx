// A card that turns in 3D toward the pointer with a holographic foil over it, after Holo
// (https://design.how/vault/holo). Whatever is inside is the print; the foil, glare and sheen lie on
// top of it and never take a click.
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { FOILS } from "./engine";
import { prefersReducedMotion, usePause } from "./runtime/use-pause";
import { HoloTilt } from "./tilt";

export function HoloCard({ children, className, foil = "holo" }: { children: ReactNode; className?: string; foil?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const engine = useRef<HoloTilt | null>(null);
  const running = usePause(host, (run) => (run ? engine.current?.start() : engine.current?.stop()));

  useEffect(() => {
    const box = host.current;
    const face = card.current;
    if (!box || !face) return;
    const next = new HoloTilt(box, face, FOILS.find((item) => item.key === foil) ?? FOILS[0]);
    engine.current = next;
    if (prefersReducedMotion()) next.renderStill();
    else if (running.current) next.start();
    return () => {
      next.destroy();
      engine.current = null;
    };
  }, [running, foil]);

  return (
    <div ref={host} className="holo-host">
      <div ref={card} className={cn("holo-card", className)}>
        {children}
        <div aria-hidden className="holo-layer holo-foil" />
        <div aria-hidden className="holo-layer holo-foil--b" />
        <div aria-hidden className="holo-layer holo-foil--c" />
        <div aria-hidden className="holo-layer holo-smear" />
        <div aria-hidden className="holo-layer holo-spot" />
        <div aria-hidden className="holo-layer holo-noise" />
        <div aria-hidden className="holo-layer holo-glare" />
        <div aria-hidden className="holo-layer holo-sheen" />
      </div>
    </div>
  );
}
