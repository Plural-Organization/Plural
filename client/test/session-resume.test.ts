import { expect, test, vi } from "vitest";
import { CommandRejected, parseLink, Projection, ranOut, SessionClient, type Command, type ErrorInfo, type HubProof, type JoinLink, type SessionOptions } from "../src";
import { Wire } from "../src/wire";

const PLAIN = { transcript: null, hostKey: null };

const CLIENT = { kind: "test", version: "0" };
const link = parseLink("ws://localhost/r_1?token=t");

test("a client given what an earlier connection knew uses it and asks only for what came after", async () => {
  const known = new Projection();
  known.ready = true;
  known.state = { ...known.state, last_seq: 41 };
  const client = new SessionClient(link, { name: "Me", client: CLIENT, projection: known });
  expect(client.projection).toBe(known);
  const hello = (await client["hello"](PLAIN)) as { since: number | null };
  expect(hello.since).toBe(41);
});

test("a client with nothing earlier replays the room's history", async () => {
  const client = new SessionClient(link, { name: "Me", client: CLIENT });
  const hello = (await client["hello"](PLAIN)) as { since: number | null };
  expect(hello.since).toBeNull();
});

const door = parseLink("ws://localhost/r_1?join=code");

test("beside a token goes the room's link, and a knock only from a room somebody opened", async () => {
  const opened = new SessionClient({ ...door, token: "t" }, { name: "Me", client: CLIENT, knock: true });
  expect(await opened["hello"](PLAIN)).toMatchObject({ token: "t", join: "code", knock: true });
  const watched = new SessionClient({ ...door, token: "t" }, { name: "Me", client: CLIENT });
  expect(await watched["hello"](PLAIN)).not.toHaveProperty("knock");
  // Without a token the link itself is the knock.
  const first = new SessionClient(door, { name: "Me", client: CLIENT, knock: true });
  expect(await first["hello"](PLAIN)).not.toHaveProperty("knock");
});

test("a wait somebody gave up is over when they come back, and nobody is typing from before", async () => {
  const projection = new Projection();
  projection.waiting = true;
  projection.typing = new Set(["p_ann"]);
  const wire = { hostKey: null, transcript: null, close: () => undefined, request: async () => undefined, envelopes: async function* () {} };
  vi.spyOn(Wire, "open").mockResolvedValue(wire as unknown as Wire);
  const client = new SessionClient({ ...door, token: "t" }, { name: "Me", client: CLIENT, projection });
  const online = new Promise<boolean>((resolve) => client.onStatus((status) => status === "online" && resolve(projection.waiting)));
  void client.events().next();
  expect(await online).toBe(false);
  expect(projection.typing.size).toBe(0);
  client.close();
  vi.restoreAllMocks();
});

type Refusal = ErrorInfo | { code: "unauthorized"; message: string };
const RAN_OUT: Refusal = { code: "unauthorized", message: "token expired", expired: true };
const REMOVED: Refusal = { code: "unauthorized", message: "access revoked" };

/** What a client says at a host that refuses these ways in and takes any other. */
async function hellos(link: JoinLink, refuse: Partial<Record<"invite" | "token", Refusal>>, options: Partial<SessionOptions> = {}) {
  const said: { invite?: string | null; token?: string | null; join?: string | null; hub?: unknown }[] = [];
  const wire = {
    hostKey: null,
    transcript: null,
    close: () => undefined,
    request: async (hello: Command) => {
      if (hello.type !== "session.hello") return;
      said.push(hello);
      const error = hello.token ? refuse.token : hello.invite ? refuse.invite : undefined;
      if (error) throw new CommandRejected(error);
    },
    envelopes: async function* () {
      yield { v: 1, id: "e_1", kind: "evt", type: "session.pending", room: "r_1", ts: "2026-12-23T00:00:00Z", payload: {} };
    },
  };
  vi.spyOn(Wire, "open").mockResolvedValue(wire as unknown as Wire);
  const client = new SessionClient(link, { name: "Me", client: CLIENT, ...options });
  try {
    for await (const event of client.events()) if (event.type === "session.pending") break;
  } finally {
    client.close();
    vi.restoreAllMocks();
  }
  return said;
}

test.each([
  ["a host", { ...RAN_OUT, message: "whatever it says" }],
  ["a host from before 0.4.15", { code: "unauthorized", message: "token expired" } as Refusal],
])("a token that ran out at %s makes way for the room's link", async (_, error) => {
  expect(await hellos({ ...door, token: "t" }, { token: error })).toMatchObject([{ token: "t" }, { token: null, join: "code" }]);
});

test("a token that ran out ends it when there is no other way in, and a removal does so beside the room's link too", async () => {
  await expect(hellos({ ...door, join: null, token: "t" }, { token: RAN_OUT })).rejects.toSatisfy(ranOut);
  await expect(hellos({ ...door, token: "t" }, { token: REMOVED })).rejects.toThrow("access revoked");
});

test("whatever the host has against a stored token, a pass from the hub is asked for in the same try", async () => {
  const hub = async () => ({ room_pass: "from the hub" }) as HubProof;
  const link = { ...door, join: null, token: "yesterday" };
  for (const token of [RAN_OUT, REMOVED]) expect(await hellos(link, { token }, { hub })).toMatchObject([{ token: "yesterday" }, { token: null, hub: { room_pass: "from the hub" } }]);
});

test("an invite somebody has just opened goes before the pass of an earlier visit, which is the way back", async () => {
  const opened = { ...door, join: null, invite: "fresh", back: "old" };
  expect(await hellos(opened, {})).toMatchObject([{ invite: "fresh", token: null }]);
  const spent = { invite: { code: "unauthorized", message: "invite is invalid or expired" } } as const;
  expect(await hellos(opened, spent)).toMatchObject([{ invite: "fresh", token: null }, { invite: null, token: "old" }]);
  await expect(hellos(opened, { ...spent, token: REMOVED })).rejects.toThrow("access revoked");
});

test("a room's link somebody has just opened asks the host only when the pass of an earlier visit is no good", async () => {
  const opened = { ...door, back: "old" };
  expect(await hellos(opened, {})).toMatchObject([{ token: "old" }]);
  expect(await hellos(opened, { token: REMOVED })).toMatchObject([{ token: "old" }, { token: null, join: "code" }]);
});

test("what was being written and who was typing is taken anew after a break", () => {
  const known = new Projection();
  known.ready = true;
  known.streaming = { m_1: "first drain the queue, " };
  known.typing = new Set(["p_ann"]);
  const client = new SessionClient(link, { name: "Me", client: CLIENT, projection: known });
  const hear = (type: string, payload: object) => client["absorb"]({ v: 1, id: "e", kind: "evt", type, payload } as never);
  hear("session.welcome", { room: "r_1", token: "t", participant: { id: "p_me" }, base_policy: [], agent: "" });
  // A host welcomes again to renew a token, which says nothing about who types.
  expect([...known.typing]).toEqual(["p_ann"]);
  hear("session.live", { streaming: { m_1: "first drain the queue, then check the backup, " }, typing: ["p_bob"] });
  hear("message.delta", { message_id: "m_1", text: "and migrate.", thinking: false });
  expect(known.streaming).toEqual({ m_1: "first drain the queue, then check the backup, and migrate." });
  expect([...known.typing]).toEqual(["p_bob"]);
});
