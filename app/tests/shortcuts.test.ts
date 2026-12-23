import { describe, expect, it } from "vitest";
import { ACTIONS, defaultKeys, pressed, refusal, SHORTCUTS, keysText, type Action } from "../src/lib/shortcuts";

const press = (key: string, code: string, mods: Partial<Record<"shiftKey" | "altKey" | "metaKey" | "ctrlKey", boolean>> = {}) => ({ key, code, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods });
const asTheyCome = Object.fromEntries(ACTIONS.map((action) => [action, SHORTCUTS[action].keys])) as Record<Action, string>;

describe("shortcuts", () => {
  it("reads the keys by the character, or by the key's place on a layout with no Latin one", () => {
    expect(pressed(press("k", "KeyK", { metaKey: true }), true)).toBe("Mod+K");
    expect(pressed(press("л", "KeyK", { metaKey: true }), true)).toBe("Mod+K");
    expect(pressed(press("Ъ", "BracketRight", { metaKey: true }), true)).toBe("Mod+]");
    // A Dvorak "k" is on the key marked V.
    expect(pressed(press("k", "KeyV", { ctrlKey: true }), false)).toBe("Mod+K");
    expect(pressed(press("∫", "KeyB", { altKey: true, shiftKey: true }), true)).toBe("Alt+Shift+B");
    expect(pressed(press("\u00a0", "Space", { altKey: true }), true)).toBe("Alt+Space");
    expect(pressed(press("Meta", "MetaLeft", { metaKey: true }), true)).toBeNull();
  });

  it("keeps Control apart from Command on a Mac, and leaves the Windows key to the system", () => {
    expect(pressed(press("k", "KeyK", { ctrlKey: true }), true)).toBe("Ctrl+K");
    expect(pressed(press("k", "KeyK", { metaKey: true }), false)).toBeNull();
  });

  it("opens the terminal by the key's place on every layout and computer", () => {
    for (const typed of ["`", "ё", "]", "^"]) {
      expect(pressed(press(typed, "Backquote", { ctrlKey: true }), true)).toBe(defaultKeys("terminal", true));
      expect(pressed(press(typed, "Backquote", { ctrlKey: true }), false)).toBe(defaultKeys("terminal", false));
    }
    expect(keysText(defaultKeys("terminal", false), false)).toBe("Ctrl+`");
  });

  it("writes them as the computer does", () => {
    expect(keysText("Mod+Shift+M", true)).toBe("⌘⇧M");
    expect(keysText("Mod+Shift+M", false)).toBe("Ctrl+Shift+M");
    expect(keysText("Alt+Space", true)).toBe("⌥Space");
  });

  it("refuses keys that type, that the system has, or that another shortcut has", () => {
    expect(refusal("Shift+M", "mission", asTheyCome)).toEqual({ why: "modifier" });
    expect(refusal("Mod+C", "mission", asTheyCome)).toEqual({ why: "reserved" });
    expect(refusal("Mod+K", "mission", asTheyCome)).toEqual({ why: "used", by: "search" });
    expect(refusal("Mod+K", "mission", { ...asTheyCome, search: "" })).toBeNull();
    expect(refusal("F6", "voice", asTheyCome)).toBeNull();
    expect(refusal("Mod+Space", "quick-prompt", asTheyCome)).toBeNull();
  });

  it("comes with keys it would accept itself", () => {
    for (const action of ACTIONS) expect(refusal(SHORTCUTS[action].keys, action, asTheyCome)).toBeNull();
  });
});
