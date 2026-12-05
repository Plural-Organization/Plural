import { expect, test } from "vitest";
import { hubProof, parseLink, SessionClient, type SessionOptions } from "../src";

const CLIENT = { kind: "test", version: "0" };

function join(link: string, asked: string[]) {
  const hub: SessionOptions["hub"] = (room, url) => {
    asked.push(`${room} ${url}`);
    return hubProof("pass", async (message) => `signed ${message.split("\n")[0]}`, url, room);
  };
  return new SessionClient(parseLink(link), { name: "Me", client: CLIENT, hub });
}

test("without a token the hello carries a pass, asked for each time", async () => {
  const asked: string[] = [];
  const client = join("wss://relay.test/r_1", asked);
  const first = (await client["hello"]()) as { hub?: { proof: string; nonce: string }; token: string | null };
  const second = (await client["hello"]()) as { hub?: { nonce: string } };
  expect(first.token).toBeNull();
  expect(first.hub?.proof).toBe("signed plural-room-join");
  expect(second.hub?.nonce).not.toBe(first.hub?.nonce);
  expect(asked).toEqual(["r_1 wss://relay.test/r_1", "r_1 wss://relay.test/r_1"]);
});

test("with a token no pass is asked for and the field is not sent", async () => {
  const asked: string[] = [];
  const hello = await join("wss://relay.test/r_1?token=t", asked)["hello"]();
  expect(asked).toEqual([]);
  expect("hub" in hello).toBe(false);
});
