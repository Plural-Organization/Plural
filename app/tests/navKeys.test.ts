import { describe, expect, it } from "vitest";
import { navCommand, nextRow } from "../src/session/useNavKeys";

const press = (key: string, mods: Partial<Record<"shiftKey" | "altKey" | "metaKey" | "ctrlKey", boolean>> = {}, code = "") => ({ key, code, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods });
const idle = { writing: false, desktop: true };

describe("navCommand", () => {
  it("steps through the rooms opened last in the desktop app only, leaving ⌘[ and ⌘] to the view history", () => {
    expect(navCommand(press("Tab", { ctrlKey: true }), idle)).toEqual({ to: "recent", step: 1 });
    expect(navCommand(press("Tab", { ctrlKey: true, shiftKey: true }), idle)).toEqual({ to: "recent", step: -1 });
    expect(navCommand(press("[", { metaKey: true }, "BracketLeft"), idle)).toBeNull();
    expect(navCommand(press("Tab", { ctrlKey: true }), { ...idle, desktop: false })).toBeNull();
  });

  it("walks rows with Shift or Alt, leaving Shift to a field with text", () => {
    expect(navCommand(press("ArrowDown", { shiftKey: true }), idle)).toEqual({ to: "row", step: 1 });
    expect(navCommand(press("ArrowUp", { shiftKey: true }), { ...idle, writing: true })).toBeNull();
    expect(navCommand(press("ArrowUp", { altKey: true }), { ...idle, writing: true })).toEqual({ to: "row", step: -1 });
    expect(navCommand(press("ArrowDown"), idle)).toBeNull();
    expect(navCommand(press("ArrowDown", { altKey: true, shiftKey: true }), { ...idle, writing: true })).toEqual({ to: "row", step: 1, unread: true });
  });

  it("finds the next wanted row round the end of the list", () => {
    const unread = [true, false, false, true];
    expect(nextRow(unread, 0, 1)).toBe(3);
    expect(nextRow(unread, 3, 1)).toBe(0);
    expect(nextRow(unread, 0, -1)).toBe(3);
    expect(nextRow(unread, -1, 1)).toBe(0);
    expect(nextRow(unread, -1, -1)).toBe(3);
    expect(nextRow([false, false], 0, 1)).toBe(-1);
  });

  it("switches organizations, and keeps the browser's own keys out of it", () => {
    expect(navCommand(press("ArrowUp", { metaKey: true, altKey: true }), idle)).toEqual({ to: "organization", step: -1 });
    expect(navCommand(press("1", { metaKey: true }, "Digit1"), idle)).toEqual({ to: "organization", index: 0 });
    expect(navCommand(press("1", { metaKey: true }, "Digit1"), { ...idle, desktop: false })).toBeNull();
    expect(navCommand(press("ArrowUp", { metaKey: true }), idle)).toBeNull();
  });
});
