// The rooms this person joined on other computers, and how each is entered again.
import { beforeEach, expect, test, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) });
});

const link = (over: Record<string, unknown> = {}) => ({ url: "wss://relay.example/r_1", room: "r_1", invite: null, token: null, join: null, key: null, ...over });

test("a new invite is used once the pass has run out, and until then the pass", async () => {
  const { rememberRoom } = await import("../src/lib/saved.ts");
  const { addJoined, connectLink } = await import("../src/state/joined.ts");
  vi.useFakeTimers();
  try {
    addJoined(link({ invite: "first" }), "Alia");
    rememberRoom(link(), "pass", "Alia");
    expect(connectLink(addJoined(link({ invite: "second" }), "Alia"))).toMatchObject({ token: "pass", invite: null });
    vi.advanceTimersByTime(86_400_000);
    // The room's link would still ask the host, who then sees the same person.
    expect(connectLink(addJoined(link({ join: "code" }), "Alia"))).toMatchObject({ token: "pass" });
    expect(connectLink(addJoined(link({ invite: "third" }), "Alia"))).toMatchObject({ token: null, invite: "third" });
  } finally {
    vi.useRealTimers();
  }
});
