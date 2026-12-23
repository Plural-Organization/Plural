import { expect, test, vi } from "vitest";
import { CommandRejected, parseLink, Projection, ranOut, SessionClient, type Command, type ErrorInfo, type JoinLink } from "../src";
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

test("a wait somebody gave up is over when they come back", async () => {
  const projection = new Projection();
  projection.waiting = true;
  const wire = { hostKey: null, transcript: null, close: () => undefined, request: async () => undefined, envelopes: async function* () {} };
  vi.spyOn(Wire, "open").mockResolvedValue(wire as unknown as Wire);
  const client = new SessionClient({ ...door, token: "t" }, { name: "Me", client: CLIENT, projection });
  const online = new Promise<boolean>((resolve) => client.onStatus((status) => status === "online" && resolve(projection.waiting)));
  void client.events().next();
  expect(await online).toBe(false);
  client.close();
  vi.restoreAllMocks();
});

/** A host that says the token ran out, and takes anything else. */
async function comeBack(link: JoinLink, error: ErrorInfo | { code: "unauthorized"; message: string }) {
  const hellos: Command[] = [];
  const wire = {
    hostKey: null,
    transcript: null,
    close: () => undefined,
    request: async (hello: Command) => {
      hellos.push(hello);
      if (hello.type === "session.hello" && hello.token) throw new CommandRejected(error);
    },
    envelopes: async function* () {
      yield { v: 1, id: "e_1", kind: "evt", type: "session.pending", room: "r_1", ts: "2026-12-23T00:00:00Z", payload: {} };
    },
  };
  vi.spyOn(Wire, "open").mockResolvedValue(wire as unknown as Wire);
  const client = new SessionClient(link, { name: "Me", client: CLIENT });
  try {
    for await (const event of client.events()) if (event.type === "session.pending") break;
  } finally {
    client.close();
    vi.restoreAllMocks();
  }
  return hellos;
}

test.each([
  ["a host", { code: "unauthorized", message: "whatever it says", expired: true }],
  ["a host from before 0.4.15", { code: "unauthorized", message: "token expired" }],
] as const)("a token that ran out at %s makes way for the room's link", async (_, error) => {
  const hellos = await comeBack({ ...door, token: "t" }, error);
  expect(hellos).toMatchObject([{ token: "t" }, { token: null, join: "code" }]);
});

test("a token that ran out ends it when there is no other way in, and a removal always does", async () => {
  const ended = comeBack({ ...door, join: null, token: "t" }, { code: "unauthorized", message: "token expired", expired: true });
  await expect(ended).rejects.toSatisfy(ranOut);
  const removed = comeBack({ ...door, token: "t" }, { code: "unauthorized", message: "access revoked", expired: false });
  await expect(removed).rejects.toThrow("access revoked");
});
