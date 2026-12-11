// The device's side of the sealed channel to a computer's daemon (ADR 0020). It mirrors
// `plural/security/channel.py`; the shared vectors in test/fixtures hold them together.

const PREFIX = "plural-remote:1";
type Bytes = Uint8Array;

export interface Transcript {
  machine: string;
  device: string;
  computer: string;
  deviceEphemeral: string;
  computerEphemeral: string;
}

const text = (value: string): Bytes => new TextEncoder().encode(value) as Bytes;

export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64url(value: string): Bytes {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** A computer's id, from its public key: the same one the daemon and the accounts service use. */
export async function machineId(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64url(key)));
  return `m_${[...digest.slice(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const lines = (transcript: Transcript): string =>
  [PREFIX, transcript.machine, transcript.device, transcript.computer, transcript.deviceEphemeral, transcript.computerEphemeral].join("\n");

export const toSign = (transcript: Transcript, side: "device" | "daemon"): Bytes => text(`${PREFIX}:${side}\n${lines(transcript)}`);

export async function sign(key: CryptoKey, message: Bytes): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign("Ed25519", key, message)));
}

export async function verify(publicKey: string, message: Bytes, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, fromBase64url(signature), message);
  } catch {
    return false;
  }
}

export async function ephemeral(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
}

export async function pairMac(secret: string, transcript: Transcript, name: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", fromBase64url(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, text(`${lines(transcript)}\n${name}`))));
}

function nonce(count: number): Bytes {
  const bytes = new Uint8Array(12);
  new DataView(bytes.buffer).setBigUint64(4, BigInt(count));
  return bytes;
}

/** One key per direction and a counter for the nonce. Calls must not overlap in one direction. */
export class Channel {
  private sent = 0;
  private received = 0;

  private constructor(
    private readonly sendKey: CryptoKey,
    private readonly receiveKey: CryptoKey,
  ) {}

  static derive(privateKey: CryptoKey, peer: string, transcript: Transcript): Promise<Channel> {
    return Channel.agree(privateKey, peer, text(lines(transcript)), { prefix: PREFIX, sends: "to-daemon", receives: "to-device" });
  }

  /** One key for each direction, tied to the whole handshake and to what it is for. */
  static async agree(privateKey: CryptoKey, peer: string, transcript: Uint8Array, use: { prefix: string; sends: string; receives: string }): Promise<Channel> {
    const theirs = await crypto.subtle.importKey("raw", fromBase64url(peer), { name: "X25519" }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: "X25519", public: theirs }, privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const salt = await crypto.subtle.digest("SHA-256", transcript as Bytes);
    const key = (direction: string, usage: KeyUsage) =>
      crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: text(`${use.prefix}:${direction}`) }, material, { name: "AES-GCM", length: 256 }, false, [usage]);
    return new Channel(await key(use.sends, "encrypt"), await key(use.receives, "decrypt"));
  }

  async seal(plain: string): Promise<string> {
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(this.sent++) }, this.sendKey, text(plain));
    return base64url(new Uint8Array(sealed));
  }

  async open(data: string): Promise<string> {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(this.received) }, this.receiveKey, fromBase64url(data));
    this.received += 1;
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  }
}
