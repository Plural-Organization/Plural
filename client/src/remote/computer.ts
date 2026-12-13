import { trimEndChar } from "../trim";
import { base64url, Channel, ephemeral, fromBase64url, machineId, pairMac, sign, toSign, verify, type Transcript } from "./channel";

// A connection from this device to one of the person's computers, through a relay (ADR 0020). The
// relay joins the two by account; trust is the computer's key, learned when the device was paired.

export interface PairedComputer {
  machine: string;
  /** The computer's public key. Whoever answers must sign with it. */
  key: string;
  relay: string;
  name: string;
}

export interface Pairing extends PairedComputer {
  secret: string;
}

export class RemoteError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const PAIR_PREFIX = "#pair=";

/** What the pairing link carries after `#`, which a browser never sends to a server. */
export function pairingFragment(pairing: Pairing): string {
  const { machine, key, secret, relay, name } = pairing;
  return PAIR_PREFIX + base64url(new TextEncoder().encode(JSON.stringify({ machine, key, secret, relay, name })));
}

/** Plural's relay, the only one a computer pairs through outside development (PLURAL_RELAY_URL). */
export const PLURAL_RELAY = "wss://relay.plrl.host"; // DEFAULT_RELAY_URL in src/plural/host/config.py must change with it.

/** A pairing or a paired computer naming a relay this device does not send its ticket to. */
export class ForeignRelay extends RemoteError {
  constructor(readonly host: string) {
    super("foreign_relay", `This link points to another relay: ${host}.`);
  }
}

let developmentRelay: string | null = null;

/** A development build's own relay, such as `ws://relay.localtest.me:8797` (docs/development.md): a shared room needs a
 * name with a dot, which loopback is not. A production build never calls this. */
export function allowDevelopmentRelay(relay: string): void {
  developmentRelay = new URL(relay).origin;
}

/** Throws unless the relay is Plural's, or one on this machine (`ws://` or `wss://`) for development. */
function checkRelay(relay: string): void {
  const url = new URL(relay);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "wss:" && url.protocol !== "ws:") throw new RemoteError("damaged", "Not a relay address.");
  if (loopback || url.origin === developmentRelay || (url.protocol === "wss:" && url.origin === PLURAL_RELAY)) return;
  throw new ForeignRelay(url.host);
}

export async function parsePairing(fragment: string): Promise<Pairing | null> {
  if (!fragment.startsWith(PAIR_PREFIX)) return null;
  try {
    const found = JSON.parse(new TextDecoder().decode(fromBase64url(fragment.slice(PAIR_PREFIX.length)))) as Record<string, unknown>;
    const { machine, key, secret, relay, name } = found;
    if (typeof machine !== "string" || typeof key !== "string" || typeof secret !== "string" || typeof relay !== "string" || typeof name !== "string") return null;
    if ((await machineId(key)) !== machine) return null;
    checkRelay(relay);
    return { machine, key, secret, relay: trimEndChar(relay, "/"), name };
  } catch (error) {
    // A link to someone else's relay is said as such, before any ticket is asked for.
    if (error instanceof ForeignRelay) throw error;
    return null;
  }
}

export interface RemoteSocket {
  send(data: string): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
}

export interface ConnectOptions {
  computer: PairedComputer;
  /** This device's own Ed25519 key. */
  device: CryptoKeyPair;
  /** A fresh ticket for "remote" from the accounts service. */
  ticket: () => Promise<string>;
  /** Only when pairing: the secret from the link and the name to ask under. */
  pair?: { secret: string; name: string };
  open?: (url: string) => RemoteSocket;
}

export interface Computer {
  name: string;
  version: string;
  request<T>(op: string, args?: Record<string, unknown>): Promise<T>;
  close(): void;
  /** Settles when the connection ends, however it ends. */
  closed: Promise<RemoteError>;
}

const HANDSHAKE_MS = 20_000;
// Pairing waits for a person at the computer.
const PAIRING_MS = 150_000;
// Starting a room can take a minute on a cold computer, and its agent a little more.
const REQUEST_MS = 180_000;

const CLOSES: Record<number, [string, string]> = {
  4401: ["ticket", "The relay did not accept this sign-in. Sign in again."],
  4404: ["offline", "That computer is not online. Check that it is awake and remote access is on."],
  4429: ["busy", "Too many connections. Wait a moment."],
  4503: ["unavailable", "The relay cannot check accounts right now. Try again shortly."],
};

function closeError(code: number): RemoteError {
  const [name, message] = CLOSES[code] ?? ["closed", "The connection to the computer ended."];
  return new RemoteError(name, message);
}

/** The messages of a socket, one at a time, then the reason it ended. */
function inbox(socket: RemoteSocket) {
  const waiting: string[] = [];
  let wake: (() => void) | null = null;
  let ended: RemoteError | null = null;
  socket.onmessage = (event) => {
    waiting.push(String(event.data));
    wake?.();
  };
  socket.onclose = (event) => {
    ended ??= closeError(event.code);
    wake?.();
  };
  return {
    async next(): Promise<Record<string, unknown>> {
      while (waiting.length === 0) {
        if (ended !== null) throw ended;
        await new Promise<void>((resolve) => (wake = resolve));
      }
      return JSON.parse(waiting.shift()!) as Record<string, unknown>;
    },
    fail(error: RemoteError): void {
      ended ??= error;
      wake?.();
    },
  };
}

export async function connectComputer(options: ConnectOptions): Promise<Computer> {
  const { computer, device, pair } = options;
  const open = options.open ?? ((url: string) => new WebSocket(url) as unknown as RemoteSocket);
  // The ticket lets whoever holds it act as this account at the relay: it goes to ours only.
  checkRelay(computer.relay);
  const ticket = await options.ticket();
  const socket = open(`${computer.relay}/computer/${computer.machine}/device`);
  const messages = inbox(socket);
  const stop = (error: RemoteError) => {
    messages.fail(error);
    socket.close();
  };
  let timer = setTimeout(() => stop(new RemoteError("timeout", "The computer did not answer.")), HANDSHAKE_MS);
  try {
    // A browser socket cannot be written to before it opens; the first write retries until it can.
    await sendWhenOpen(socket, JSON.stringify({ type: "computer.connect", ticket }));
    if ((await messages.next()).type !== "computer.ready") throw new RemoteError("protocol", "The relay answered something else.");
    const mine = await ephemeral();
    const deviceKey = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey)));
    socket.send(JSON.stringify({ type: "remote.hello", v: 1, device: deviceKey, ephemeral: mine.publicKey }));
    const welcome = await messages.next();
    const transcript: Transcript = {
      machine: computer.machine,
      device: deviceKey,
      computer: computer.key,
      deviceEphemeral: mine.publicKey,
      computerEphemeral: String(welcome.ephemeral),
    };
    if (welcome.type !== "remote.welcome" || !(await verify(computer.key, toSign(transcript, "daemon"), String(welcome.signature)))) {
      throw new RemoteError("not_your_computer", "What answered is not the computer this device was paired with.");
    }
    const channel = await Channel.derive(mine.privateKey, transcript.computerEphemeral, transcript);
    socket.send(
      JSON.stringify({
        type: "remote.proof",
        signature: await sign(device.privateKey, toSign(transcript, "device")),
        pair: pair === undefined ? null : { name: pair.name, mac: await pairMac(pair.secret, transcript, pair.name) },
      }),
    );
    if (pair !== undefined) {
      clearTimeout(timer);
      timer = setTimeout(() => stop(new RemoteError("timeout", "Nobody answered on the computer.")), PAIRING_MS);
    }
    const first = await opened(channel, await messages.next());
    if (first.type !== "accepted") throw new RemoteError(String(first.code), String(first.message));
    clearTimeout(timer);
    return established(socket, messages, channel, String(first.computer), String(first.version));
  } catch (error) {
    clearTimeout(timer);
    socket.close();
    throw error instanceof RemoteError ? error : new RemoteError("protocol", "The connection to the computer failed.");
  }
}

async function sendWhenOpen(socket: RemoteSocket, data: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      socket.send(data);
      return;
    } catch (error) {
      if (attempt >= 200) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function opened(channel: Channel, message: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (message.type !== "remote.sealed") throw new RemoteError("protocol", "The computer sent an unsealed message.");
  return JSON.parse(await channel.open(String(message.data))) as Record<string, unknown>;
}

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: RemoteError) => void;
  timer: ReturnType<typeof setTimeout>;
}

function established(socket: RemoteSocket, messages: ReturnType<typeof inbox>, channel: Channel, name: string, version: string): Computer {
  const waiting = new Map<string, Waiting>();
  let count = 0;
  // Sealing counts the nonce, so one message is sealed and sent before the next.
  let sending: Promise<void> = Promise.resolve();
  const closed = (async (): Promise<RemoteError> => {
    try {
      for (;;) {
        const message = await opened(channel, await messages.next());
        if (message.type === "refused") throw new RemoteError(String(message.code), String(message.message));
        const found = waiting.get(String(message.id));
        if (found === undefined) continue;
        waiting.delete(String(message.id));
        clearTimeout(found.timer);
        const error = message.error as { code: string; message: string } | null;
        if (error) found.reject(new RemoteError(error.code, error.message));
        else found.resolve(message.result);
      }
    } catch (error) {
      const reason = error instanceof RemoteError ? error : new RemoteError("protocol", "The connection to the computer failed.");
      socket.close();
      for (const item of waiting.values()) {
        clearTimeout(item.timer);
        item.reject(reason);
      }
      waiting.clear();
      return reason;
    }
  })();
  let ended: RemoteError | null = null;
  void closed.then((reason) => (ended = reason));
  return {
    name,
    version,
    closed,
    close: () => {
      messages.fail(new RemoteError("closed", "The connection to the computer ended."));
      socket.close();
    },
    request<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
      if (ended !== null) return Promise.reject(ended);
      const id = String(++count);
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new RemoteError("timeout", "The computer did not answer."));
        }, REQUEST_MS);
        waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
        sending = sending
          .then(async () => socket.send(JSON.stringify({ type: "remote.sealed", data: await channel.seal(JSON.stringify({ type: "request", id, op, args })) })))
          .catch(() => messages.fail(new RemoteError("closed", "The connection to the computer ended.")));
      });
    },
  };
}
