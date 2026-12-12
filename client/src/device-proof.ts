// A device's proof that it holds a key with host rights on the host's computer (ADR 0039). It signs the
// handshake of the sealed connection it came on, so the proof is worth nothing on another one. It mirrors
// `plural/security/device_proof.py`; the shared vectors in test/fixtures hold them together.

import { sign } from "./remote/channel";

const PREFIX = "plural-device:1";

export function joinMessage(transcript: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(`${PREFIX}:join\n`);
  const message = new Uint8Array(head.length + transcript.length);
  message.set(head);
  message.set(transcript, head.length);
  return message;
}

/** A key this device holds, and the public half the computer knows it by. */
export interface DeviceKey {
  key: string;
  privateKey: CryptoKey;
}

export async function proveDevice(device: DeviceKey, transcript: Uint8Array): Promise<{ key: string; signature: string }> {
  return { key: device.key, signature: await sign(device.privateKey, joinMessage(transcript)) };
}
