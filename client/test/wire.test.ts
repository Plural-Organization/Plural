import { afterEach, expect, test, vi } from "vitest";
import { Wire } from "../src/wire";

// A link that is open but carries nothing back, as a socket left over from another network.
class SilentSocket extends EventTarget {
  closed = false;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(): void {}
  close(): void {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a request with no answer drops the link, so the session connects again", async () => {
  vi.stubGlobal("WebSocket", SilentSocket);
  const wire = await Wire.open("ws://relay/r_1", "r_1");
  vi.useFakeTimers();
  const sent = wire.request({ type: "chat.send", text: "hi", to: null, mentions: [] }, null);
  const failed = expect(sent).rejects.toThrow("request timed out");
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
  expect((await wire.envelopes().next()).done).toBe(true);
});
