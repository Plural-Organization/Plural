import { describe, expect, it } from "vitest";
import { backStack, handheld } from "../src/lib/device";

const device = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });

describe("handheld", () => {
  it("knows a phone and a tablet from a computer", () => {
    expect(handheld(device("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", 5))).toBe(true);
    expect(handheld(device("Mozilla/5.0 (Linux; Android 16; Pixel 10)", 5))).toBe(true);
    expect(handheld(device("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5))).toBe(true);
    expect(handheld(device("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"))).toBe(false);
    expect(handheld(device("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10))).toBe(false);
  });
});

describe("backStack", () => {
  // A browser's history, as far as the stack sees it: back drops the pushed state.
  const browser = () => {
    const history = { state: null as unknown, pushed: 0, pushState: (state: unknown) => void ((history.state = state), history.pushed++) };
    return history;
  };

  it("closes the top layer first and keeps an entry for what is left", () => {
    const history = browser();
    const stack = backStack(history);
    const closed: string[] = [];
    const remove: Record<string, () => void> = {};
    const back = () => {
      history.state = null;
      stack.pop();
    };
    // A panel opened with its screen registers first, as a child's effect does.
    remove.panel = stack.add(() => (closed.push("panel"), remove.panel!()));
    remove.screen = stack.add(() => (closed.push("screen"), remove.screen!()), "bottom");
    expect(history.pushed).toBe(1);
    back();
    expect(history.pushed).toBe(2);
    back();
    expect(closed).toEqual(["panel", "screen"]);
    expect(history.pushed).toBe(2);
  });
});
