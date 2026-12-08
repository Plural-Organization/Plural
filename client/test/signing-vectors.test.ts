import { expect, test } from "vitest";
import { hubProof, roomJoinMessage } from "../src";
import vectors from "./fixtures/signing-vectors.json";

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
