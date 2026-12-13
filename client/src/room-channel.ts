// The client's side of the sealed channel to a room's host (ADR 0037). It mirrors
// `plural/security/room_channel.py`; the shared vectors in test/fixtures hold them together.

import { Channel, ephemeral, fromBase64url, verify } from "./remote/channel";

const PREFIX = "plural-room:1";
const MAX_SUCCESSIONS = 32;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

/** The other side did not prove that it is a room's host, or what it sent cannot be read. */
export class HostNotProven extends Error {
  constructor(readonly detail: string) {
    super("The host could not prove who it is, so nothing was sent to it. Try again, or ask the host for a new link.");
  }
}

/** Web Crypto is missing here, or too old for the channel: an old browser, or a page not served over https. */
export class ChannelUnsupported extends Error {
  constructor() {
    super("This browser cannot open an encrypted session. Use a recent Chrome, Edge, Safari or Firefox over https, or the Plural app.");
  }
}

/** The other side does hold `key`, but it is not the key this room is known by. */
export class UnexpectedHost extends Error {
  constructor(readonly key: string) {
    super("Another computer answered for this room, so nothing was sent to it. If the host moved to a new computer, leave this session and join it again.");
  }
}

/**
 * The host proved itself. From now on the client knows the room by `hostKey` and no other: after a
 * handover, the key it knew before belongs to someone who no longer hosts the room.
 */
export interface Met {
  channel: Channel;
  hostKey: string;
  /** What a device signs to prove it has host rights on the host's computer (ADR 0039). */
  transcript: Uint8Array;
}

interface Ephemeral {
  privateKey: CryptoKey;
  publicKey: string;
}

interface SealWelcome {
  ephemeral: string;
  host_key: string;
  signature: string;
  successions: string[];
}

function readWelcome(value: unknown): SealWelcome {
  const { type, ephemeral: theirs, host_key, signature, successions = [] } = (value ?? {}) as Record<string, unknown>;
  const statements = Array.isArray(successions) && successions.length <= MAX_SUCCESSIONS && successions.every((item) => typeof item === "string");
  if (type !== "seal.welcome" || typeof theirs !== "string" || !KEY.test(theirs) || typeof host_key !== "string" || !KEY.test(host_key) || typeof signature !== "string" || !statements) {
    throw new HostNotProven("that is not a host's answer");
  }
  return { ephemeral: theirs, host_key, signature, successions: successions as string[] };
}

/** One connection: `hello` is sent first, `finish` reads what the host answers. */
export class Greeting {
  private constructor(
    private readonly room: string,
    private readonly expectedKey: string,
    private readonly mine: Ephemeral,
  ) {}

  static async start(room: string, expectedKey: string, mine?: Ephemeral): Promise<Greeting> {
    try {
      await crypto.subtle.importKey("raw", fromBase64url(expectedKey), { name: "Ed25519" }, false, ["verify"]);
      return new Greeting(room, expectedKey, mine ?? (await ephemeral()));
    } catch {
      throw new ChannelUnsupported();
    }
  }

  get hello(): { type: "seal.hello"; v: 1; ephemeral: string } {
    return { type: "seal.hello", v: 1, ephemeral: this.mine.publicKey };
  }

  /** The channel, once the host proved it holds the key this room is known by. */
  async finish(answer: unknown): Promise<Met> {
    const welcome = readWelcome(answer);
    const transcript = [PREFIX, this.room, welcome.host_key, this.mine.publicKey, welcome.ephemeral].join("\n");
    if (!(await verify(welcome.host_key, bytes(`${PREFIX}:host\n${transcript}`), welcome.signature))) {
      throw new HostNotProven("the host did not prove its key");
    }
    // Only now: an address that cannot sign for a key must not make a client ask about it.
    if (!(await follows(this.expectedKey, welcome.host_key, this.room, welcome.successions))) throw new UnexpectedHost(welcome.host_key);
    try {
      const channel = await Channel.agree(this.mine.privateKey, welcome.ephemeral, bytes(transcript), { prefix: PREFIX, sends: "to-host", receives: "to-guest" });
      return { channel, hostKey: welcome.host_key, transcript: bytes(transcript) };
    } catch {
      throw new HostNotProven("the host sent a key that cannot be used");
    }
  }
}

/**
 * Whether `key` is the expected one, or the one its holder's word leads to (ADR 0019). A statement's
 * time limit is for the relay: a client that was away during the handover reads it days later.
 */
export async function follows(expected: string, key: string, room: string, successions: readonly string[]): Promise<boolean> {
  if (expected === key) return true;
  let current = expected;
  for (const statement of successions) {
    const claims = await signedSuccession(statement);
    if (claims === null || claims.room !== room) return false;
    // Those before the host this client knew are not about it.
    if (claims.from === current) current = claims.to;
  }
  return current === key;
}

async function signedSuccession(statement: string): Promise<{ room: string; from: string; to: string } | null> {
  const [body, signature, ...rest] = statement.split(".");
  if (body === undefined || signature === undefined || rest.length > 0) return null;
  try {
    const raw = fromBase64url(body);
    const { room, from_key, to_key } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as Record<string, unknown>;
    if (typeof room !== "string" || typeof from_key !== "string" || typeof to_key !== "string") return null;
    return (await verify(from_key, raw, signature)) ? { room, from: from_key, to: to_key } : null;
  } catch {
    return null;
  }
}
