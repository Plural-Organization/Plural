// The app's problems are one stack: the same one again is one line, a lasting one goes when it is
// over, and a failure nothing caught is told there rather than lost, with the page's noise left out.
import { expect, test } from "vitest";
import { crashText, dismiss, report, resolve, snapshot, watchCrashes } from "../src/state/problems.ts";

const texts = (list: { text: string }[]) => list.map((problem) => problem.text);

test("the same problem again is one line, moved last under its id; the stack keeps the newest four", () => {
  report("a");
  report("b");
  report("a");
  expect(texts(snapshot())).toEqual(["b", "a"]);
  const first = snapshot()[1]!.id;
  report("a");
  expect(snapshot()[1]!.id).toBe(first);
  ["c", "d", "e"].forEach((text) => report(text));
  expect(texts(snapshot())).toEqual(["a", "c", "d", "e"]);
  snapshot().forEach((problem) => dismiss(problem.id));
  expect(snapshot()).toEqual([]);
});

test("a problem with a key is replaced while it lasts and goes when resolved", () => {
  report("Plural Hub cannot be reached.", { key: "hub", sticky: true });
  report("Plural Hub cannot be reached.", { key: "hub", sticky: true });
  expect(snapshot()).toHaveLength(1);
  expect(snapshot()[0]!.sticky).toBe(true);
  resolve("hub");
  expect(snapshot()).toEqual([]);
});

test("a crash is told; a page's noise is not", () => {
  expect(crashText(new Error("x is undefined"))).toBe("x is undefined");
  expect(crashText(new DOMException("stop", "AbortError"))).toBeNull();
  expect(crashText("ResizeObserver loop completed with undelivered notifications.")).toBeNull();
  expect(crashText("Script error.")).toBeNull();
  const handlers: Record<string, (event: never) => void> = {};
  watchCrashes({ addEventListener: ((type: string, handler: (event: never) => void) => (handlers[type] = handler)) as Window["addEventListener"] }, (text) => `broke: ${text}`);
  handlers.unhandledrejection!({ reason: new Error("send failed") } as never);
  handlers.error!({ error: null, message: "ResizeObserver loop limit exceeded" } as never);
  expect(texts(snapshot())).toEqual(["broke: send failed"]);
});

test("a lasting problem that was closed is told again only after it was over", () => {
  snapshot().forEach((problem) => dismiss(problem.id));
  report("Plural Hub cannot be reached.", { key: "hub", sticky: true });
  dismiss(snapshot()[0]!.id);
  report("Plural Hub cannot be reached.", { key: "hub", sticky: true });
  expect(snapshot()).toEqual([]);
  resolve("hub");
  report("Plural Hub cannot be reached.", { key: "hub", sticky: true });
  expect(snapshot()).toHaveLength(1);
  resolve("hub");
  // One that goes by itself is told again while it lasts.
  report("Not allowed.", { key: "inbox:me" });
  dismiss(snapshot()[0]!.id);
  report("Not allowed.", { key: "inbox:me" });
  expect(snapshot()).toHaveLength(1);
  resolve("inbox:me");
});
