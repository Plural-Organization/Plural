// A system alert is a courtesy: where it cannot be shown, whatever asked for it goes on.
import { afterEach, expect, test, vi } from "vitest";
import { canNotify, notify } from "../src/state/preferences.ts";

vi.mock("~/lib/analytics", () => ({ trackSetting: () => undefined }));

afterEach(() => vi.unstubAllGlobals());

const page = (userAgent: string, made: () => void) => {
  vi.stubGlobal("document", { hasFocus: () => false });
  vi.stubGlobal("navigator", { userAgent });
  vi.stubGlobal(
    "Notification",
    class {
      static permission = "granted";
      constructor() {
        made();
      }
    },
  );
};

test("a browser that refuses to make an alert does not break its caller", () => {
  const refuse = vi.fn(() => {
    throw new TypeError("Illegal constructor");
  });
  page("Mozilla/5.0 (Macintosh)", refuse);
  expect(() => notify("Anna mentioned you", "look")).not.toThrow();
  expect(refuse).toHaveBeenCalledOnce();
});

test("alerts are neither offered nor tried on Android, and work elsewhere", () => {
  const made = vi.fn();
  page("Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile", made);
  expect(canNotify()).toBe(false);
  notify("done", "");
  expect(made).not.toHaveBeenCalled();
  page("Mozilla/5.0 (Macintosh)", made);
  expect(canNotify()).toBe(true);
  notify("done", "");
  expect(made).toHaveBeenCalledOnce();
});
