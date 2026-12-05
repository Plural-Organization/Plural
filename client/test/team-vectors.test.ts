import { expect, test } from "vitest";
import { hubProof, isTunnelHost, joinMessage, requestMessage, roomJoinMessage } from "../src";
import vectors from "./fixtures/team-vectors.json";

test("the messages signed match the Python reference", () => {
  for (const item of vectors.requests) {
    const hash = item.message.split("\n").at(-1)!;
    expect(requestMessage(item.method, item.path, hash, item.timestamp, item.nonce)).toBe(item.message);
  }
  for (const item of vectors.joins) {
    expect(joinMessage(item.url, item.room, item.timestamp, item.nonce)).toBe(item.message);
  }
});

test("a join with a room pass is the one the Python host checks, signature included", async () => {
  const pkcs8 = Uint8Array.from(vectors.identity.pkcs8_hex.match(/../g)!, (byte) => parseInt(byte, 16));
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  const sign = async (message: string) => Buffer.from(await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(message))).toString("base64url");
  for (const item of vectors.room_joins) {
    const { ts, nonce, room_pass: roomPass } = item.proof;
    expect(roomJoinMessage(item.url, item.room, ts, nonce)).toBe(item.message);
    expect(await hubProof(roomPass, sign, item.url, item.room, { timestamp: ts, nonce })).toEqual(item.proof);
  }
});

test("tunnel hosts are told apart as the Python host does", () => {
  for (const item of vectors.tunnel_hosts) {
    expect(isTunnelHost(item.host), item.host).toBe(item.tunnel);
  }
});
