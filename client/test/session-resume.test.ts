import { expect, test } from "vitest";
import { parseLink, Projection, SessionClient } from "../src";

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
