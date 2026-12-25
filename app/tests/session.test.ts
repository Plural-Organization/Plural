// What the page's session store does with the events a host sends: who it alerts, what it keeps across a
// closed view, and what it refuses. The connection is faked at the client's event stream.
import { CommandRejected, JoinRefused, parseLink, SessionClient, type Event, type Role } from "@plural/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { alertNotice, flagTitle } from "../src/lib/alert.ts";
import { track } from "../src/lib/analytics.ts";
import { forgetRoom, rememberRoom } from "../src/lib/saved.ts";
import { forgetParked, messageOf, openedBy, peekParked, previewUrl, SessionStore } from "../src/session/useSession.ts";
import { entered, joined } from "../src/state/joined.ts";

vi.mock("~/i18n", async () => ({ t: (await import("./i18nMock")).t, lang: () => "en" }));
vi.mock("../src/lib/alert", () => ({ alertMention: vi.fn(), alertNotice: vi.fn(), flagTitle: vi.fn() }));
vi.mock("../src/lib/saved", () => ({ forgetRoom: vi.fn(), rememberRoom: vi.fn(), trustKey: vi.fn() }));
vi.mock("../src/lib/analytics", () => ({ peopleIn: () => 1, track: vi.fn(), trackCommand: vi.fn() }));
vi.mock("../src/state/mission", () => ({ attachLive: () => () => undefined }));
vi.mock("../src/state/joined", () => ({ joined: vi.fn(() => []), entered: vi.fn() }));
vi.mock("../src/platform", () => ({ clientInfo: () => ({ kind: "desktop", version: "0.0.0" }) }));

beforeEach(() => vi.stubGlobal("window", { location: { origin: "app://plural" } }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const requests: Event[] = [
  { type: "approval.requested", approval: { id: "ap_1", call: { id: "t1", name: "bash", risk: "exec", subject: "ls", args: {} }, provenance: { initiator_id: "p_guest", initiator_role: "participant", origin: "direct", read_only: false, handoff: false, mixed: false }, timeout_at: "2026-10-28T23:00:00Z", suggested_patterns: [], warnings: [], folder: null } },
  { type: "proposal.created", proposal: { id: "pr_1", author_id: "p_guest", text: "Review this", delivery: "now", attachments: [], client_request_id: null } },
  { type: "join.requested", request: { id: "j_1", name: "Newcomer", client: "web", requested_at: "2026-10-28T22:00:00Z" } },
];

async function deliver(role: Role, events: Event[], room = "r_1") {
  let done = false;
  vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* (this: SessionClient) {
    this.projection.meId = "p_me";
    this.projection.state = { ...this.projection.state, participants: { p_me: { id: "p_me", name: "Me", role, connected: true } } };
    let seq = 0;
    for (const event of events) {
      this.projection.apply({ seq: ++seq, id: `e${seq}`, ts: "2026-10-28T22:00:00Z", actor_id: null, event });
      yield event;
    }
    done = true;
  });
  const failure = vi.fn();
  const store = new SessionStore(parseLink(`ws://localhost/${room}?token=test`), "Me", failure);
  const close = store.start();
  await vi.waitFor(() => expect(done).toBe(true));
  expect(failure).not.toHaveBeenCalled();
  return { store, close };
}

test("the host hears participant proposals; approvals and knocks flag the tab, the agent's sound is theirs", async () => {
  const { close } = await deliver("host", requests);
  close();
  expect(alertNotice).toHaveBeenCalledExactlyOnceWith("A request needs your attention");
  expect(flagTitle).toHaveBeenCalledTimes(2);
  expect(flagTitle).toHaveBeenCalledWith("A request needs your attention");
});

test.each(["participant", "viewer"] as const)("%s does not hear approval requests they cannot decide", async (role) => {
  const { close } = await deliver(role, requests);
  close();
  expect(alertNotice).not.toHaveBeenCalled();
  expect(flagTitle).not.toHaveBeenCalled();
});

test("a guest joining alerts the host, while the host's own join does not", async () => {
  const { close } = await deliver("host", [
    { type: "participant.joined", participant: { id: "p_me", name: "Me", role: "host", connected: true, sealed: false } },
    { type: "participant.joined", participant: { id: "p_guest", name: "Alia", role: "participant", connected: true, sealed: false } },
  ]);
  close();
  expect(alertNotice).toHaveBeenCalledExactlyOnceWith("Alia joined");
});

test("a participant welcome counts one successful room join", async () => {
  const welcome: Event = { type: "session.welcome", room: "r_1", token: "pass", participant: { id: "p_me", name: "Me", role: "participant", connected: true, sealed: false }, base_policy: [], agent: "demo" };
  const { close } = await deliver("participant", [welcome, welcome]);
  close();
  expect(track).toHaveBeenCalledExactlyOnceWith("room_joined", { role: "participant", via: "link" });
});

test("the person the host's seat is offered to hears it, and no one else does", async () => {
  const offered = (id: string): Event => ({ type: "host.handover_offered", name: "Alia", participant_id: id });
  const mine = await deliver("participant", [offered("p_me")]);
  mine.close();
  expect(alertNotice).toHaveBeenCalledExactlyOnceWith("The host is offered to you");
  vi.clearAllMocks();
  const other = await deliver("participant", [offered("p_other")]);
  other.close();
  expect(alertNotice).not.toHaveBeenCalled();
});

async function refused(code: "unauthorized" | "forbidden"): Promise<string> {
  vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* () {
    yield* [] as never[];
    throw new CommandRejected({ code, message: "x" });
  });
  const reasons: string[] = [];
  new SessionStore(parseLink("wss://relay.plrl.host/r_1?join=abc"), "Me", (reason) => reasons.push(reason)).start();
  await vi.waitFor(() => expect(reasons).toHaveLength(1));
  return reasons[0]!;
}

test("a server whose configuration changed is refused in words of the app", () => {
  // The host's own words (`McpHub.toggle`).
  const said = "docs has changed since it was shown; look at what it runs now and turn it on again";
  expect(messageOf(new CommandRejected({ code: "invalid", message: said }))).toMatch(/^The configuration of .* has changed since you saw it, so it was not turned on\./);
});

test("a link that no longer works is explained, and a removed person is told so", async () => {
  expect(await refused("unauthorized")).toContain("expired or the host reset it");
  expect(await refused("forbidden")).toBe("The host removed you from this room.");
});

test("a pass that ran out is kept, also when nobody answered the knock; a removal takes it", async () => {
  const end = async (error: Error, { waiting = false, link = "wss://relay.plrl.host/r_1?token=pass" } = {}) => {
    vi.clearAllMocks();
    vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* (this: SessionClient) {
      yield* [] as never[];
      this.projection.waiting = waiting;
      throw error;
    });
    const over = vi.fn();
    new SessionStore(parseLink(link), "Me", over).start();
    await vi.waitFor(() => expect(over).toHaveBeenCalledOnce());
    return { said: over.mock.calls[0]![0] as string, kept: vi.mocked(forgetRoom).mock.calls.length === 0 };
  };
  expect(await end(new CommandRejected({ code: "unauthorized", message: "token expired", expired: true }))).toMatchObject({ kept: true });
  const unanswered = new JoinRefused("the host did not answer in time, ask them again");
  expect(await end(unanswered, { waiting: true })).toEqual({ said: "The host did not answer in time, ask them again.", kept: true });
  // A device the computer turned away waited for nobody.
  expect(await end(new JoinRefused("this device has no host rights"))).toMatchObject({ kept: false });
  expect(await end(new CommandRejected({ code: "unauthorized", message: "access revoked" }))).toMatchObject({ kept: false });
});

test("an opened room comes back by the link it was joined with, beside its pass", async () => {
  const link = parseLink("wss://relay.plrl.host/r_1?join=code");
  vi.mocked(joined).mockReturnValue([{ room: "r_1", link, host: null, name: "Me", joinedAt: 1, seenAt: 1 }]);
  let hello: unknown;
  vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* (this: SessionClient) {
    yield* [] as never[];
    hello = await this["hello"]({ transcript: null, hostKey: null });
  });
  new SessionStore({ ...link, join: null, token: "pass" }, "Me", vi.fn()).start();
  await vi.waitFor(() => expect(hello).toMatchObject({ token: "pass", join: "code", knock: true }));
  vi.mocked(joined).mockReturnValue([]);
});

test("an invite is spent by the first welcome: the view opened again comes in with the pass it gave", async () => {
  const hellos: unknown[] = [];
  vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* (this: SessionClient) {
    hellos.push(await this["hello"]({ transcript: null, hostKey: null }));
    yield { type: "session.welcome", room: "r_1", token: "pass", participant: { id: "p_me", name: "Me", role: "viewer", connected: true, sealed: false }, base_policy: [], agent: "Claude", sandbox: false };
  });
  const store = new SessionStore({ ...parseLink("wss://relay.plrl.host/r_1?invite=fresh"), back: "old" }, "Me", vi.fn());
  store.start()();
  store.start();
  await vi.waitFor(() => expect(hellos).toHaveLength(2));
  // Closed before it was let in: the invite is still good.
  expect(hellos[1]).toMatchObject({ invite: "fresh", token: null });
  await vi.waitFor(() => expect(entered).toHaveBeenCalledWith("r_1"));
  store.start();
  await vi.waitFor(() => expect(hellos).toHaveLength(3));
  expect(hellos[2]).toMatchObject({ invite: null, token: "pass" });
});

function offline() {
  let status: ((connection: "connecting" | "online" | "offline") => void) | undefined;
  vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* () { yield* [] as never[]; });
  vi.spyOn(SessionClient.prototype, "onStatus").mockImplementation((listener) => {
    status = listener;
    return () => undefined;
  });
  const send = vi.spyOn(SessionClient.prototype, "send").mockResolvedValue(undefined);
  const store = new SessionStore(parseLink("ws://localhost/r_1?token=test"), "Me", vi.fn());
  const close = store.start();
  return { store, close, send, status: (connection: "connecting" | "online" | "offline") => status?.(connection) };
}

test("an image fetch lost with the connection can be asked again after the reconnect", () => {
  const { store, close, send, status } = offline();
  try {
    status("online");
    store.fetchPicture("a_1");
    store.fetchPicture("a_1");
    expect(send).toHaveBeenCalledTimes(1);
    status("offline");
    status("online");
    store.fetchPicture("a_1");
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    close();
  }
});

test("a picture the app already has is not fetched, before or after a reconnect", () => {
  vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: vi.fn() }));
  const { store, close, send, status } = offline();
  try {
    status("online");
    store.adoptPicture("a_2", "blob:mine");
    store.fetchPicture("a_2");
    status("offline");
    status("online");
    store.fetchPicture("a_2");
    expect(send).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

test("a session opened again resumes from what the closed view knew", async () => {
  const first = await deliver("host", [{ type: "participant.joined", participant: { id: "p_guest", name: "Alia", role: "participant", connected: true, sealed: false } }], "r_park");
  const projection = first.store.snapshot().projection;
  // The projection is ready once the host's snapshot has been applied; the stand-in sets it.
  projection.ready = true;
  first.close();
  expect(peekParked("r_park")?.meId).toBe("p_me");
  const again = new SessionStore(parseLink("ws://localhost/r_park?token=test"), "Me", vi.fn());
  again.start();
  expect(again.snapshot().projection).toBe(projection);
  expect(peekParked("r_park")).toBeNull();
  forgetParked("r_park");
});

test("a closed view that never got going is not kept", async () => {
  const { close } = await deliver("host", [], "r_cold");
  close();
  expect(peekParked("r_cold")).toBeNull();
});

test("the preview address must be a page on the room's relay", () => {
  expect(previewUrl("wss://relay.example/r_1", "/p/abc")).toBe("https://relay.example/p/abc");
  expect(() => previewUrl("wss://relay.example/r_1", "https://evil.example/")).toThrow("outside its relay");
  expect(() => previewUrl("wss://relay.example/r_1", "javascript:alert(1)")).toThrow();
});

test("a person's own address is the room's with their token", () => {
  const { store, close } = offline();
  try {
    expect(store.address()).toBe("ws://localhost/r_1?token=test");
  } finally {
    close();
  }
});

test("a session whose sign-in ran out says so once, however many commands it refuses", async () => {
  const { store, close, send } = offline();
  send.mockRejectedValue(new CommandRejected({ code: "unauthorized", message: "token expired" }));
  for (let count = 0; count < 3; count += 1) {
    store.send({ type: "run.abort" });
    store.notify("dim", `between ${count}`);
  }
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  await Promise.resolve();
  const said = () => store.snapshot().feed.items.filter((item) => item.kind === "notice" && item.tone === "danger");
  expect(said()).toMatchObject([{ text: "Your sign-in to this session has expired. Open the session again." }]);
  await expect(store.request({ type: "run.abort" })).rejects.toThrow("Open the session again");
  close();
});

test("a session this computer hosts keeps no pass among those of joined ones, unless it was joined from another computer", async () => {
  const welcome = (role: Role): Event => ({ type: "session.welcome", room: "r_1", token: "pass", participant: { id: "p_me", name: "Me", role, connected: true, sealed: true }, base_policy: [], agent: "", sandbox: false });
  (await deliver("host", [welcome("host")])).close();
  expect(rememberRoom).not.toHaveBeenCalled();
  vi.mocked(joined).mockReturnValue([{ room: "r_1", link: { join: null } } as never]);
  (await deliver("host", [welcome("host")])).close();
  vi.mocked(joined).mockReturnValue([]);
  (await deliver("viewer", [welcome("viewer")])).close();
  expect(rememberRoom).toHaveBeenCalledTimes(2);
});

test("a renewed pass in the host's link leaves the open session alone, and opens one that ended", () => {
  const link = (token: string, port = 1, key = "A".repeat(43)) => `ws://127.0.0.1:${port}/r_1?token=${token}&key=${key}`;
  expect(openedBy(link("old"), link("new"), false)).toBe(link("old"));
  expect(openedBy(link("old"), link("new"), true)).toBe(link("new"));
  expect(openedBy(link("old"), link("new", 2), false)).toBe(link("new", 2));
  expect(openedBy(link("old"), link("new", 1, "B".repeat(43)), false)).toBe(link("new", 1, "B".repeat(43)));
});

test("words of a reply are told a few times a second, anything else at once", async () => {
  vi.useFakeTimers();
  try {
    let push: (event: Event) => void = () => undefined;
    vi.spyOn(SessionClient.prototype, "events").mockImplementation(async function* () {
      for (;;) yield await new Promise<Event>((resolve) => (push = resolve));
    });
    const store = new SessionStore(parseLink("ws://localhost/r_words?token=test"), "Me", vi.fn());
    const heard = vi.fn();
    store.subscribe(heard);
    const close = store.start();
    const word = async () => {
      push({ type: "message.delta", message_id: "m_1", text: "word ", thinking: false });
      await vi.advanceTimersByTimeAsync(10);
    };
    await vi.advanceTimersByTimeAsync(1000);
    heard.mockClear();
    for (let index = 0; index < 100; index += 1) await word();
    expect(heard.mock.calls.length).toBeLessThan(14);
    expect(heard.mock.calls.length).toBeGreaterThan(4);
    const reply = store.snapshot().feed.items.at(-1);
    expect(reply?.kind === "assistant" && reply.text).toBe("word ".repeat(100));
    vi.stubGlobal("requestAnimationFrame", (draw: () => void) => setTimeout(draw, 16));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    await vi.advanceTimersByTimeAsync(200);
    await word();
    await vi.advanceTimersByTimeAsync(20);
    await word();
    heard.mockClear();
    store.notify("dim", "a note");
    await vi.advanceTimersByTimeAsync(17);
    expect(heard).toHaveBeenCalledOnce();
    close();
  } finally {
    vi.useRealTimers();
  }
});
