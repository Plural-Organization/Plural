import type { InboxRequest } from "@plural/client";
import { describe, expect, it, vi } from "vitest";
import { DIALOGS, onScreen } from "../src/lib/onScreen";
import { letterOf } from "../src/lib/shortcuts";
import { bareKey, requestCommand } from "../src/session/useRequestKeys";

const join = { kind: "join", id: "j1" } as InboxRequest;
const call = { kind: "approval", id: "a1", approval: { id: "a1", folder: null, suggested_patterns: ["npm run*"] } } as unknown as InboxRequest;
const folder = { kind: "approval", id: "a2", approval: { id: "a2", folder: { folder: "/tmp/x" } } } as unknown as InboxRequest;

describe("requestCommand", () => {
  it("answers a knock three ways and ignores other keys", () => {
    expect(requestCommand(join, "v", false)).toEqual({ type: "join.decide", request_id: "j1", decision: "viewer" });
    expect(requestCommand(join, "x", false)).toBeNull();
  });

  it("keeps lasting rules with the host and folder keys apart", () => {
    expect(requestCommand(call, "a", false)).toMatchObject({ decision: "always" });
    expect(requestCommand(call, "a", true)).toBeNull();
    expect(requestCommand(folder, "y", false)).toBeNull();
    expect(requestCommand(folder, "w", false)).toMatchObject({ decision: "write" });
  });
});

describe("bareKey", () => {
  // No DOM here: just enough of one for the checks bareKey makes.
  const key = (target: unknown = null) => ({ key: "y", target, defaultPrevented: false, repeat: false, isComposing: false, metaKey: false, ctrlKey: false, altKey: false }) as unknown as KeyboardEvent;
  const root = (covered: boolean) => ({ offsetParent: {}, closest: (selector: string) => (selector === "[inert]" && covered ? {} : null) }) as unknown as HTMLElement;
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("document", { querySelector: () => null });

  it("answers in the session on screen", () => {
    expect(bareKey(key(), root(false))).toBe(true);
  });

  it("does not answer for a session a channel lies over", () => {
    expect(bareKey(key(), root(true))).toBe(false);
  });

  it("answers beside a lesson's card, which is no dialog in the way", () => {
    expect(DIALOGS).toContain('[role="dialog"]:not(.guide-card)');
  });
});

it("a session under a channel is not on screen for any shortcut", () => {
  const session = (covered: boolean, hidden = false) => ({ offsetParent: hidden ? null : {}, closest: () => (covered ? {} : null) }) as unknown as HTMLElement;
  expect([onScreen(session(false)), onScreen(session(true)), onScreen(session(false, true)), onScreen(null)]).toEqual([true, false, false, false]);
});

it("reads an answer by the key's place on a layout with no Latin letters", () => {
  const press = (key: string, code: string, shiftKey = false) => letterOf({ key, code, shiftKey, metaKey: false, ctrlKey: false, altKey: false });
  expect([press("y", "KeyY"), press("н", "KeyY"), press("т", "KeyN"), press("Y", "KeyY", true)]).toEqual(["y", "y", "n", "Y"]);
});
