// What is saved about the look is kept, except a wallpaper the app no longer has.
import { beforeEach, expect, test, vi } from "vitest";

const saved = new Map<string, string>();

beforeEach(() => {
  saved.clear();
  vi.resetModules();
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), localStorage: globalThis.localStorage });
  vi.stubGlobal("document", { documentElement: { classList: { toggle: () => undefined }, style: { setProperty: () => undefined } } });
});

test.each([
  ["none", "none"],
  ["custom", "custom"],
  ["dots", "dots"],
  ["a-scene-that-went", "aero"],
])("a saved wallpaper %s opens as %s", async (wallpaper, opened) => {
  saved.set("plural.desktop.appearance", JSON.stringify({ wallpaper }));
  const { setAppearance } = await import("../src/state/appearance");
  setAppearance({});
  expect((JSON.parse(saved.get("plural.desktop.appearance")!) as { wallpaper: string }).wallpaper).toBe(opened);
});
