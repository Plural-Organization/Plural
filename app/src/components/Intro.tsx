// The first time the app opens after install: Plural's name and what it is, rising into place on a
// soft glow, then the app. Only opacity and position move, so a modest Mac plays it as smoothly as any.
// Plays once, skips on any click or key, and steps aside for people who prefer less motion.
import { useEffect, useState } from "react";
import { handheld } from "~/lib/device";

const KEY = "plural.desktop.intro";
const LENGTH = 2600;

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

export function Intro({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const finish = () => {
      setLeaving(true);
      markSeen();
      setTimeout(onDone, 420);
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
        setTimeout(onDone, 420);
      }}
    >
      <div className="intro-glow absolute size-[38rem] rounded-full" />
      <div className="pixel-grid opacity-40" />

      <div className="relative flex flex-col items-center text-center">
        <p className="intro-word bg-linear-to-br from-white via-[#e9e3ff] to-[#b9a8ff] bg-clip-text font-display text-7xl font-bold tracking-tight text-transparent">Plural</p>
        <p className="intro-tag mt-3 text-base text-white/60">Your team and its agents, in one workspace.</p>
      </div>

      <p className="intro-skip absolute bottom-6 text-2xs tracking-[0.2em] text-white/30 uppercase">{handheld() ? "Tap to skip" : "Click or press any key to skip"}</p>
    </div>
  );
}
