// Joining a shared room as a member of its organization (ADR 0025): the hub's pass says who this is,
// and this device signs that the pass is its own. The Python host makes the same string
// (src/plural/security/identity.py `room_join_message`); signing-vectors.json holds the values.
import type { HubProof } from "../protocol";
import { fromBase64url } from "../remote/channel";

/** A fixed time and nonce, for tests that compare against the Python reference. */
export interface Stamp {
  timestamp?: number;
  nonce?: string;
}

export function freshNonce(): string {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** When the hub gave the pass, in seconds. The host checks a join by the hub's clock, and this computer's may be wrong. */
function givenAt(roomPass: string): number {
  const [claims = ""] = roomPass.split(".");
  const { iat } = JSON.parse(new TextDecoder().decode(fromBase64url(claims))) as { iat: string };
  return Math.floor(Date.parse(iat) / 1000);
}

export function roomJoinMessage(url: string, room: string, timestamp: number, nonce: string): string {
  return `plural-room-join\n${url}\n${room}\n${timestamp}\n${nonce}`;
}

/** `session.hello.hub`. `sign` is the ed25519 signature of the text, base64url, by the device key the pass was asked for. */
export async function hubProof(roomPass: string, sign: (message: string) => Promise<string>, url: string, room: string, stamp: Stamp = {}): Promise<HubProof> {
  const timestamp = stamp.timestamp ?? givenAt(roomPass);
  const nonce = stamp.nonce ?? freshNonce();
  return { room_pass: roomPass, url, ts: timestamp, nonce, proof: await sign(roomJoinMessage(url, room, timestamp, nonce)) };
}
