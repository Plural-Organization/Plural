// Pixel threshold: where the template's images come from. FIXED, except how they are served.
// The three plates are a few kilobytes each and are built into the page as data URLs: the app is
// opened from a file, where a picture asked for with crossOrigin (as WebGL needs) does not load.
import dust from "../media/arcade-dust.webp?inline";
import grain from "../media/arcade-grain.webp?inline";
import moire from "../media/arcade-moire.webp?inline";

const PLATES: Record<string, string> = {
  "/vault/arcade-moire.webp": moire,
  "/vault/arcade-grain.webp": grain,
  "/vault/arcade-dust.webp": dust,
};

export function mediaUrl(path: string): string {
  return PLATES[path] ?? path;
}
