// The living wallpapers: early-2000s scenes built from a few soft layers that drift, not from pixels.
// Each layer is blurred once and then only moved, so the compositor carries the motion; the colours
// come from CSS (see .live-* in index.css) and differ for light and dark.
import type { LiveKind } from "~/lib/wallpapers";
import { cn } from "~/lib/utils";
import { DotsScene, PhaseScene } from "./NewScenes";
import { Ribbons } from "./Ribbons";
import { SymbolsScene } from "./SymbolsScene";

/** `still` holds the scene in place: behind a chat it is a picture, not a film. */
export function LiveScene({ kind, still = false }: { kind: LiveKind; still?: boolean }) {
  if (kind === "symbols") return <SymbolsScene still={still} />;
  if (kind === "dots") return <DotsScene still={still} />;
  if (kind === "phase") return <PhaseScene still={still} />;
  if (kind === "aero") {
    return (
      <div className={cn("live-scene live-aero absolute inset-0", still && "live-still")}>
        <div className="live-flare absolute" />
        <Ribbons still={still} />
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
