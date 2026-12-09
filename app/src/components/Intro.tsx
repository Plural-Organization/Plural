// The first time the app opens after install: the crew runs in, hops together, bursts into pixels,
// and the pixels settle into Plural's logo, a group of people, before the wordmark rises under it.
// Plays once, skips on any click or key, and steps aside for people who prefer less motion.
import { useEffect, useMemo, useState } from "react";
import { handheld } from "~/lib/device";
import { LOGO_ROWS } from "~/lib/logo-grid";
import { Critter } from "./details/Crew";

const KEY = "plural.desktop.intro";
const LENGTH = 4600;

export function introSeen(): boolean {
  try {
    return localStorage.getItem(KEY) === "1" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Plays again next time; harmless.
  }
}

/** Four of the crew, one for each person in the logo, named so each gets its own orb colour. */
const CREW = [
  { name: "plural", from: [0, -60], at: [0, -66] },
  { name: "explore", from: [-70, -5], at: [-74, 6] },
  { name: "review", from: [70, 10], at: [74, 6] },
  { name: "ship", from: [-20, 70], at: [0, 62] },
] as const;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function Intro({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const W = LOGO_ROWS[0]!.length;
  const H = LOGO_ROWS.length;

  // Every pixel of the logo, with where it flies in from and when it lands.
  const pixels = useMemo(() => {
    const next = random(42);
    const cells: { x: number; y: number; dx: number; dy: number; delay: number }[] = [];
    LOGO_ROWS.forEach((row, y) =>
      [...row].forEach((cell, x) => {
        if (cell !== "#") return;
        const angle = next() * Math.PI * 2;
        const distance = 18 + next() * 40;
        const fromCentre = Math.hypot(x - W / 2, y - H / 2);
        cells.push({ x, y, dx: Math.cos(angle) * distance, dy: Math.sin(angle) * distance, delay: fromCentre * 14 + next() * 220 });
      }),
    );
    return cells;
  }, [W, H]);

  useEffect(() => {
    const finish = () => {
      setLeaving(true);
      markSeen();
      setTimeout(onDone, 520);
    };
    const timer = setTimeout(finish, LENGTH);
    const skip = () => {
      clearTimeout(timer);
      finish();
    };
    window.addEventListener("keydown", skip, { once: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", skip);
    };
  }, [onDone]);

  return (
    <div
      className="overlay intro fixed inset-0 z-[60] flex cursor-pointer items-center justify-center overflow-hidden bg-[#07060c] text-white"
      data-leaving={leaving || undefined}
      onClick={() => {
        if (leaving) return;
        setLeaving(true);
        markSeen();
        setTimeout(onDone, 520);
      }}
    >
      <div className="intro-glow absolute size-[38rem] rounded-full" />
      <div className="pixel-grid opacity-40" />

      <div className="relative flex flex-col items-center">
        <div className="relative size-56">
          {/* The crew runs in, bounces in a ring, then bursts. */}
          {CREW.map((member, index) => (
            <div
              key={member.name}
              className="intro-runner absolute top-1/2 left-1/2"
              style={
                {
                  "--from-x": `${member.from[0]}vw`,
                  "--from-y": `${member.from[1]}vh`,
                  "--at-x": `${member.at[0]}px`,
                  "--at-y": `${member.at[1]}px`,
                  animationDelay: `${index * 90}ms`,
                } as React.CSSProperties
              }
            >
              <div className="intro-hop" style={{ animationDelay: `${900 + index * 60}ms` }}>
                <Critter name={member.name} mood="working" size={52} />
              </div>
            </div>
          ))}

          {/* The burst settles into the logo, pixel by pixel. */}
          <svg viewBox={`0 0 ${W} ${H}`} className="intro-logo absolute inset-0 size-full overflow-visible" shapeRendering="crispEdges" aria-label="Plural">
            <defs>
              <linearGradient id="intro-fill" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#ffffff" />
                <stop offset=".55" stopColor="#e9e3ff" />
                <stop offset="1" stopColor="#b9a8ff" />
              </linearGradient>
            </defs>
            <g fill="url(#intro-fill)">
              {pixels.map((pixel) => (
                <rect
                  key={`${pixel.x}-${pixel.y}`}
                  x={pixel.x}
                  y={pixel.y}
                  width="1.02"
                  height="1.02"
                  className="intro-pixel"
                  style={{ "--dx": `${pixel.dx}px`, "--dy": `${pixel.dy}px`, animationDelay: `${1550 + pixel.delay}ms` } as React.CSSProperties}
                />
              ))}
            </g>
          </svg>
        </div>

        <p className="intro-word mt-9 font-display text-5xl font-bold tracking-tight">Plural</p>
        <p className="intro-tag mt-2 text-sm text-white/55">Your team, one agent, the same room.</p>
      </div>

      <p className="intro-skip absolute bottom-6 text-2xs tracking-[0.2em] text-white/30 uppercase">{handheld() ? "Tap to skip" : "Click or press any key to skip"}</p>
    </div>
  );
}
