import { afterEach, expect, it, vi } from "vitest";
import { SessionClient } from "./session";
import { Wire } from "./wire";

afterEach(() => vi.restoreAllMocks());

it("a client closed while it connects says no hello, so it spends no invite", async () => {
  let opened!: (wire: Wire) => void;
  const request = vi.fn();
  const close = vi.fn();
  const wire = { hostKey: null, transcript: null, request, close, envelopes: async function* () {} } as unknown as Wire;
  vi.spyOn(Wire, "open").mockReturnValue(new Promise((resolve) => (opened = resolve)));
  const client = new SessionClient({ url: "ws://h/r_1", room: "r_1", invite: "pass", token: null, join: null, key: null }, { name: "Kai", client: { kind: "web", version: "0" } });
  const events = client.events();
  const ended = events.next();
  client.close();
  opened(wire);
  expect((await ended).done).toBe(true);
  expect(request).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
});
