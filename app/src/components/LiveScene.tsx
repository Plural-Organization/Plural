// The living wallpapers: early-2000s scenes built from a few soft layers that drift, not from pixels.
// Each layer is blurred once and then only moved, so the compositor carries the motion; the colours
// come from CSS (see .live-* in index.css) and differ for light and dark.
import type { LiveKind } from "~/lib/wallpapers";
import { cn } from "~/lib/utils";
import { DotsScene, PeakScene, PhaseScene } from "./NewScenes";
import { SymbolsScene } from "./SymbolsScene";

/** Light swooshes across the sky, the way a 2000s desktop drew them. */
function Ribbons() {
  return (
    <svg className="live-ribbons absolute inset-0 size-full" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <linearGradient id="live-ribbon-a" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--live-ribbon-1)" stopOpacity="0" />
          <stop offset=".45" stopColor="var(--live-ribbon-1)" />
          <stop offset="1" stopColor="var(--live-ribbon-2)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="live-ribbon-b" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--live-ribbon-2)" stopOpacity="0" />
          <stop offset=".55" stopColor="var(--live-ribbon-3)" />
          <stop offset="1" stopColor="var(--live-ribbon-1)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="live-drift-a" d="M-200 620 C 250 380, 620 760, 1000 520 S 1650 300, 1900 460 L1900 560 C 1600 420, 1300 640, 1000 640 S 300 520, -200 760 Z" fill="url(#live-ribbon-a)" />
      <path className="live-drift-b" d="M-200 780 C 300 600, 700 900, 1100 700 S 1700 560, 1900 660 L1900 730 C 1650 660, 1350 800, 1100 790 S 350 720, -200 880 Z" fill="url(#live-ribbon-b)" />
      <path className="live-drift-c" d="M-200 380 C 200 240, 560 460, 900 330 S 1500 150, 1900 280 L1900 320 C 1550 220, 1200 400, 900 390 S 250 330, -200 450 Z" fill="url(#live-ribbon-a)" opacity=".7" />
    </svg>
  );
}

/** `still` holds the scene in place: behind a chat it is a picture, not a film. */
export function LiveScene({ kind, still = false }: { kind: LiveKind; still?: boolean }) {
  if (kind === "symbols") return <SymbolsScene still={still} />;
  if (kind === "peak") return <PeakScene still={still} />;
  if (kind === "dots") return <DotsScene />;
  if (kind === "phase") return <PhaseScene still={still} />;
  if (kind === "aero") {
    return (
      <div className={cn("live-scene live-aero absolute inset-0", still && "live-still")}>
        <div className="live-flare absolute" />
        <Ribbons />
      </div>
    );
  }
  if (kind === "chrome") {
    return (
      <div className={cn("live-scene live-chrome absolute inset-0", still && "live-still")}>
        <span className="live-metal live-metal-a absolute" />
        <span className="live-metal live-metal-b absolute" />
        <span className="live-metal live-metal-c absolute" />
        <div className="live-sheen absolute inset-0" />
      </div>
    );
  }
  return (
    <div className={cn("live-scene live-iris absolute inset-0", still && "live-still")}>
      <span className="live-pearl live-pearl-a absolute" />
      <span className="live-pearl live-pearl-b absolute" />
      <span className="live-pearl live-pearl-c absolute" />
      <span className="live-pearl live-pearl-d absolute" />
      <div className="live-sheen absolute inset-0" />
    </div>
  );
}
