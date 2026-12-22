// The chosen wallpaper behind a view: the scene, a halftone screen over it, a wash of the page
// colour from below so text stays readable, and grain, the way capy.ai frames its art.
import { WALLPAPERS, wallpaperUrl } from "~/lib/wallpapers";
import { LiveScene } from "./LiveScene";
import { cn } from "~/lib/utils";
import { useAppearance, useDark } from "~/state/appearance";

export function Backdrop({ strength = "full" }: { strength?: "full" | "quiet" }) {
  const appearance = useAppearance();
  const dark = useDark();
  const live = appearance.wallpaper === "custom" ? undefined : WALLPAPERS.find((item) => item.id === appearance.wallpaper)?.live;
  if (live !== undefined) {
    // A living scene carries its own light and dark colours and is never screened into dots: only a
    // wash of the page colour from below, so the list under the heading stays readable.
    return (
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <LiveScene kind={live} still={strength === "quiet"} />
        {strength === "quiet" ? <div className="absolute inset-0" style={{ background: "color-mix(in srgb, var(--background) 78%, transparent)" }} /> : null}
        <div className={cn("absolute inset-x-0 bottom-0", strength === "quiet" ? "h-full" : "h-2/5")} style={{ background: "linear-gradient(to bottom, transparent, color-mix(in srgb, var(--background) 82%, transparent))" }} />
      </div>
    );
  }
  const image =
    appearance.wallpaper === "custom" && appearance.custom
      ? `url("${appearance.custom}")`
      : (() => {
          const scene = WALLPAPERS.find((item) => item.id === appearance.wallpaper);
          return scene ? wallpaperUrl(scene) : null;
        })();
  if (image === null) return null;
  // The scenes are dark; in light mode a heavier wash turns them into a pastel under dark text.
  const base = dark ? appearance.dim : Math.max(0.66, appearance.dim + 0.4);
  const dim = strength === "quiet" ? Math.min(0.92, base + 0.35) : base;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="wallpaper-art absolute inset-0 bg-cover bg-center" style={{ backgroundImage: image }} />
      {appearance.halftone ? <div className="wallpaper-halftone absolute inset-0" /> : null}
      <div className="absolute inset-0" style={{ background: `color-mix(in srgb, var(--background) ${Math.round(dim * 100)}%, transparent)` }} />
      <div className={cn("absolute inset-x-0 bottom-0", strength === "quiet" ? "h-full" : "h-1/2")} style={{ background: "linear-gradient(to bottom, transparent, var(--background) 92%)" }} />
      <div className="wallpaper-grain absolute inset-0" />
    </div>
  );
}

/** A small live preview of a wallpaper for the picker. */
export function WallpaperThumb({ id, custom }: { id: string; custom?: string | null }) {
  const scene = WALLPAPERS.find((item) => item.id === id);
  const image = id === "custom" && custom ? `url("${custom}")` : scene ? wallpaperUrl(scene) : null;
  return (
    <span className="relative block size-full overflow-hidden">
      {image ? <span className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: image }} /> : <span className="absolute inset-0 bg-background" />}
      {image && scene?.live === undefined ? <span className="wallpaper-halftone absolute inset-0 opacity-70" /> : null}
    </span>
  );
}
