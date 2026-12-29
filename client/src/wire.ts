import { decodeEnvelope } from "./decode";
import type { Command, Envelope, ErrorInfo } from "./protocol";
import { PROTOCOL_VERSION } from "./protocol";
import type { Channel } from "./remote/channel";
import { Greeting } from "./room-channel";

export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const SAMPLE_MS = 1000;
// A new device of the host's waits for the person to answer the computer's dialog, which gives up after two minutes.
const PAIRING_TIMEOUT_MS = 150_000;
// Sealed and in base64 a message is a third longer, and the relay takes MAX_MESSAGE_BYTES.
const MAX_PLAIN_BYTES = 3_100_000;

export class CommandRejected extends Error {
  constructor(readonly error: Omit<ErrorInfo, "expired"> & Partial<ErrorInfo>) {
    super(`${error.code}: ${error.message}`);
  }
}

/** The pass into the room only ran out: its holder still belongs there. A host from before 0.4.15 says so in words alone. */
export function ranOut(error: unknown): boolean {
  return error instanceof CommandRejected && (error.error.expired === true || (error.error.code === "unauthorized" && error.error.message === "token expired"));
}

/** The host answered a knock with no: its reason is meant for the person, as it is. */
export class JoinRefused extends CommandRejected {
  constructor(reason: string) {
    super({ code: "forbidden", message: reason });
  }
}

export class ConnectionClosed extends Error {
  constructor(
    message: string,
    /** How the other side closed it, when it did. */
    readonly closed: { code: number; reason: string } | null = null,
  ) {
    super(message);
  }
}

/** Closed by the relay with no place for one more connection. */
const RATE_LIMITED = 4429;
/** Closed by the relay as the room's host is not connected to it. */
const NO_HOST = 4404;
/** What a host and a relay from 0.4.15 on say then; a relay from before says nothing. */
const NO_ROOM = "There is no room in this session right now. You get in as soon as there is.";

/** Why there is no place in the room for now, or null when that is not what `error`, from before the client was let in, is about. */
export function noRoom(error: unknown): string | null {
  if (error instanceof CommandRejected) return error.error.code === "rate_limited" ? error.error.message : null;
  return error instanceof ConnectionClosed && error.closed?.code === RATE_LIMITED ? error.closed.reason || NO_ROOM : null;
}

/** Whether the room's computer is away, as the relay says. */
export const hostAway = (error: unknown): boolean => error instanceof ConnectionClosed && error.closed?.code === NO_HOST;

/** A host that proves a key answers at once. One that says nothing runs a Plural from before the channel, or is cut off. */
export class HostSilent extends ConnectionClosed {
  constructor() {
    super("The host did not answer the encrypted greeting. It may run an older Plural.");
  }
}

// A relay may serve only Plural clients. A browser cannot set this header and is let in by its origin.
export const USER_AGENT = "plural-client";

/** Half an emoji, as `slice` leaves when it cuts a text inside one, is no text to the host: it cannot
 * read the message, not even whom to answer, and the link would be given up for dead. */
const wholeCharacters = (_key: string, value: unknown): unknown => (typeof value === "string" ? value.replace(/\p{Surrogate}/gu, "\ufffd") : value);

function openSocket(url: string): WebSocket {
  if (typeof document !== "undefined") {
    return new WebSocket(url);
  }
  return new WebSocket(url, { headers: { "user-agent": USER_AGENT } } as never);
}

interface Pending {
  resolve: (envelope: Envelope) => void;
  reject: (error: Error) => void;
  /** Gives up on the answer after `ms`, from now. */
  wait: (ms: number) => void;
}

export class Wire {
  private readonly pending = new Map<string, Pending>();
  private readonly queue: (Envelope | null)[] = [];
  private waiter: ((value: Envelope | null) => void) | null = null;
  private seal: Seal | null = null;
  private lost = new ConnectionClosed("connection closed");
  private over = false;
  private sampler: ReturnType<typeof setInterval> | undefined;
  private buffered = 0;
  private movedAt = 0;

  private constructor(
    private readonly socket: WebSocket,
    private readonly room: string,
  ) {
    socket.addEventListener("message", (message) => this.receive(message.data));
    socket.addEventListener("close", (event) => {
      this.lost = new ConnectionClosed("connection closed", { code: event.code, reason: event.reason });
      this.ended();
    });
    socket.addEventListener("error", () => this.ended());
  }

  /** With the key of the room's host, everything is sealed for it, and nothing is sent before it proves that key. */
  static async open(url: string, room: string, key: string | null): Promise<Wire> {
    const wire = await Wire.connect(url, room);
    if (key !== null) await wire.greet(key);
    return wire;
  }

  /** The key to know the room's host by from now on; null on a connection that is not sealed. */
  get hostKey(): string | null {
    return this.seal?.hostKey ?? null;
  }

  /** The handshake that sealed this connection, which a device signs (ADR 0039); null when it is not sealed. */
  get transcript(): Uint8Array | null {
    return this.seal?.transcript ?? null;
  }

  private static connect(url: string, room: string): Promise<Wire> {
    return new Promise((resolve, reject) => {
      const socket = openSocket(url);
      const failed = () => reject(new ConnectionClosed("cannot connect"));
      socket.addEventListener("error", failed, { once: true });
      socket.addEventListener(
        "open",
        () => {
          socket.removeEventListener("error", failed);
          resolve(new Wire(socket, room));
        },
        { once: true },
      );
    });
  }

  private async greet(key: string): Promise<void> {
    this.seal = new Seal(this.socket, (text) => this.take(text), () => this.close());
    let silent = false;
    const timer = setTimeout(() => {
      silent = true;
      this.close();
    }, REQUEST_TIMEOUT_MS);
    try {
      await this.seal.greet(this.room, key);
    } catch (error) {
      this.close();
      throw silent ? new HostSilent() : error;
    } finally {
      clearTimeout(timer);
    }
  }

  async request(command: Command, token: string | null): Promise<void> {
    // It may have closed while the hello was made ready, which can take a pass from the hub.
    if (this.over) throw this.lost;
    const envelope: Envelope = {
      v: PROTOCOL_VERSION,
      id: `c_${randomHex(10)}`,
      kind: "cmd",
      type: command.type,
      room: this.room,
      ts: new Date().toISOString(),
      actor: null,
      seq: null,
      to: null,
      token,
      re: null,
      ok: null,
      error: null,
      payload: payloadOf(command),
    };
    // No answer in time means the link is dead: after a change of network a socket can stay open
    // without ever closing. Closing it ends the session's loop, which connects again.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const quiet = Date.now() - this.movedAt;
        if (quiet < REQUEST_TIMEOUT_MS) {
          wait(REQUEST_TIMEOUT_MS - quiet);
          return;
        }
        this.settle(envelope.id, new ConnectionClosed("request timed out"));
        this.close();
      }, ms);
    };
    const reply = new Promise<Envelope>((resolve, reject) => {
      this.pending.set(envelope.id, { resolve, reject, wait });
    });
    wait(REQUEST_TIMEOUT_MS);
    this.sampler ??= setInterval(() => this.sample(), SAMPLE_MS);
    try {
      const text = JSON.stringify(envelope, wholeCharacters);
      const [ack] = await Promise.all([reply, this.seal === null ? this.socket.send(text) : this.seal.send(text)]);
      if (ack.ok !== true) {
        throw new CommandRejected(ack.error ?? { code: "internal", message: "rejected" });
      }
    } finally {
      clearTimeout(timer);
      this.pending.delete(envelope.id);
      if (this.pending.size === 0) {
        clearInterval(this.sampler);
        this.sampler = undefined;
      }
    }
  }

  /** What waits to leave gets less: the link is alive, only slow, and an answer waits behind a file on its way out. */
  private sample(): void {
    const buffered = this.socket.bufferedAmount;
    if (buffered < this.buffered) this.movedAt = Date.now();
    this.buffered = buffered;
  }

  async *envelopes(): AsyncGenerator<Envelope> {
    for (;;) {
      const next = this.queue.shift();
      if (next === undefined) {
        const value = await new Promise<Envelope | null>((resolve) => {
          this.waiter = resolve;
        });
        if (value === null) {
          return;
        }
        yield value;
      } else if (next === null) {
        return;
      } else {
        yield next;
      }
    }
  }

  close(): void {
    this.socket.close();
    this.seal?.fail(this.lost);
    this.finish();
  }

  /** The other side closed. What it sealed before that is still being opened: why it closed, often. */
  private ended(): void {
    if (this.seal === null) this.finish();
    else void this.seal.drained(this.lost).then(() => this.finish());
  }

  private receive(data: unknown): void {
    if (typeof data !== "string" || data.length > MAX_MESSAGE_BYTES) {
      return;
    }
    if (this.seal === null) this.take(data);
    else this.seal.receive(data);
  }

  private take(text: string): void {
    const envelope = decodeEnvelope(text);
    if (envelope === null) {
      return;
    }
    if (envelope.kind === "ack" && envelope.re !== null) {
      this.pending.get(envelope.re)?.resolve(envelope);
      return;
    }
    // The host asks its computer whether this device may be the host: the hello is answered once the person did.
    if (envelope.type === "session.pending" && envelope.payload.device === true) this.pending.forEach((request) => request.wait(PAIRING_TIMEOUT_MS));
    this.push(envelope);
  }

  private push(value: Envelope | null): void {
    const waiter = this.waiter;
    if (waiter !== null) {
      this.waiter = null;
      waiter(value);
    } else {
      this.queue.push(value);
    }
  }

  private finish(): void {
    this.over = true;
    this.push(null);
    for (const [id] of this.pending) {
      this.settle(id, this.lost);
    }
  }

  private settle(id: string, error: Error): void {
    this.pending.get(id)?.reject(error);
  }
}

/** The sealed side of one connection (ADR 0037). Messages are counted, so both directions go one at a time, in order. */
class Seal {
  hostKey: string | null = null;
  transcript: Uint8Array | null = null;
  private channel: Channel | null = null;
  private sending: Promise<unknown> = Promise.resolve();
  private opening: Promise<unknown>;
  private ready!: () => void;
  private readonly welcome: Promise<string>;
  private welcomed: { resolve: (text: string) => void; reject: (error: Error) => void } | null = null;

  constructor(
    private readonly socket: WebSocket,
    private readonly take: (text: string) => void,
    private readonly broken: () => void,
  ) {
    // What comes after the welcome waits until the key is checked.
    this.opening = new Promise<void>((resolve) => (this.ready = resolve));
    this.welcome = new Promise((resolve, reject) => (this.welcomed = { resolve, reject }));
    this.welcome.catch(() => undefined);
  }

  async greet(room: string, key: string): Promise<void> {
    const greeting = await Greeting.start(room, key);
    this.socket.send(JSON.stringify(greeting.hello));
    const met = await greeting.finish(parsed(await this.welcome));
    this.channel = met.channel;
    this.hostKey = met.hostKey;
    this.transcript = met.transcript;
    this.ready();
  }

  receive(text: string): void {
    if (this.welcomed !== null) {
      this.welcomed.resolve(text);
      this.welcomed = null;
    } else {
      this.opening = this.opening.then(() => this.unseal(text));
    }
  }

  async send(text: string): Promise<void> {
    if (text.length * 3 > MAX_PLAIN_BYTES && new TextEncoder().encode(text).length > MAX_PLAIN_BYTES) {
      throw new CommandRejected({ code: "invalid", message: "That is too large to send." });
    }
    const channel = this.channel;
    if (channel === null) throw new ConnectionClosed("connection closed");
    const sent = this.sending.then(async () => this.socket.send(JSON.stringify({ type: "seal.data", data: await channel.seal(text) })));
    this.sending = sent.catch(() => this.broken());
    await sent;
  }

  /** Resolves once everything that came in has been read. */
  async drained(lost: ConnectionClosed): Promise<void> {
    this.fail(lost);
    await this.opening;
  }

  fail(lost: ConnectionClosed): void {
    this.welcomed?.reject(lost);
    if (this.welcomed !== null) this.ready();
    this.welcomed = null;
  }

  private async unseal(text: string): Promise<void> {
    if (this.channel === null) return;
    try {
      const message = parsed(text) as { type?: unknown; data?: unknown } | null;
      if (message?.type !== "seal.data" || typeof message.data !== "string") throw new Error("not sealed");
      this.take(await this.channel.open(message.data));
    } catch {
      // Not the host's words, or not in their order: someone stands in between.
      this.channel = null;
      this.broken();
    }
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function payloadOf(command: Command): Envelope["payload"] {
  const { type: _type, ...rest } = command;
  return rest as Envelope["payload"];
}

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
