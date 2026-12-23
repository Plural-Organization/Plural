import { expect, test } from "vitest";
import { fromBase64url, hubProof, joinMessage, parseLink, SessionClient, type SessionOptions } from "../src";

const PLAIN = { transcript: null, hostKey: null };

const CLIENT = { kind: "test", version: "0" };
// Given long ago by this computer's clock: only the hub's counts.
const PASS = `${btoa(JSON.stringify({ iat: "2026-12-18T10:00:00.250000Z" }))}.signature`;

function join(link: string, asked: string[]) {
  const hub: SessionOptions["hub"] = (room, url) => {
    asked.push(`${room} ${url}`);
    return hubProof(PASS, async (message) => `signed ${message.split("\n")[0]}`, url, room);
  };
  return new SessionClient(parseLink(link), { name: "Me", client: CLIENT, hub });
}

test("without a token the hello carries a pass, asked for each time", async () => {
  const asked: string[] = [];
  const client = join("wss://relay.plrl.host/r_1", asked);
  const first = (await client["hello"](PLAIN)) as { hub?: { proof: string; nonce: string; ts: number }; token: string | null };
  const second = (await client["hello"](PLAIN)) as { hub?: { nonce: string } };
  expect(first.token).toBeNull();
  expect(first.hub?.proof).toBe("signed plural-room-join");
  expect(first.hub?.ts).toBe(Date.UTC(2026, 11, 18, 10) / 1000);
  expect(second.hub?.nonce).not.toBe(first.hub?.nonce);
  expect(asked).toEqual(["r_1 wss://relay.plrl.host/r_1", "r_1 wss://relay.plrl.host/r_1"]);
});

test("with a token no pass is asked for and the field is not sent", async () => {
  const asked: string[] = [];
  const hello = await join("wss://relay.plrl.host/r_1?token=t", asked)["hello"](PLAIN);
  expect(asked).toEqual([]);
  expect("hub" in hello).toBe(false);
});

test("a device the host's computer paired proves itself in every hello, only on a sealed connection", async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const asked: string[] = [];
  const client = new SessionClient(parseLink("wss://relay.plrl.host/r_1?token=t"), {
    name: "Me",
    client: CLIENT,
    device: async (hostKey) => {
      asked.push(hostKey);
      return { key: "phone", privateKey: pair.privateKey };
    },
  });
  const sealed = { transcript: new Uint8Array([1, 2, 3]), hostKey: "host" };
  const hello = (await client["hello"](sealed)) as { device?: { key: string; signature: string } };
  expect(hello.device?.key).toBe("phone");
  expect(await crypto.subtle.verify("Ed25519", pair.publicKey, fromBase64url(hello.device!.signature), joinMessage(sealed.transcript))).toBe(true);
  expect("device" in (await client["hello"](PLAIN))).toBe(false);
  expect(asked).toEqual(["host"]);
});
