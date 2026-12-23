import { withDefaults } from "./reduce";
import { decodeEvent, decodeRecord, ProtocolError } from "./decode";
import type { JoinLink } from "./link";
import { Projection } from "./projection";
import type { ClientInfo, Command, Envelope, ErrorCode, Event, HubProof } from "./protocol";
import { type DeviceKey, proveDevice } from "./device-proof";
import { CommandRejected, ConnectionClosed, HostSilent, JoinRefused, ranOut, Wire } from "./wire";

const INITIAL_DELAY_MS = 250;
const MAX_DELAY_MS = 2000;
const FATAL = new Set<ErrorCode>(["unauthorized", "forbidden", "version_mismatch"]);

export type ConnectionStatus = "connecting" | "online" | "offline";

export interface SessionOptions {
  name: string;
  client: ClientInfo;
  /** `key` is the one to know the room's host by from now on: after a handover it is another one. */
  onWelcome?: (welcome: { room: string; token: string; key: string | null }) => void;
  /** Joins a shared room as a member of its organization (ADR 0025): asked only while there is no token, each time with a fresh pass. */
  hub?: (room: string, url: string) => Promise<HubProof>;
  /** This device's key when the computer with `hostKey` gave it host rights (ADR 0039), or null. */
  device?: (hostKey: string) => Promise<DeviceKey | null>;
  /** Somebody waits for this room to open: when their pass ran out, the host is asked to let them in again. A connection nobody looks at leaves this out, or it would ring at the host's door. */
  knock?: boolean;
  /** What an earlier connection to this room knew: the client continues from its last event instead of replaying the history. */
  projection?: Projection;
}

export interface Session {
  readonly projection: Projection;
  readonly status: ConnectionStatus;
  /** The room's address with this person's own token, for starting a host that takes the room over; null before they are in. */
  readonly address?: string | null;
  /** The host's key, proven on a sealed connection (ADR 0037); null before that, and in a room that is not sealed. */
  readonly hostKey?: string | null;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  events(): AsyncIterable<Event>;
  send(command: Command): Promise<void>;
  close(): void;
}

export class SessionClient implements Session {
  readonly projection: Projection;
  private token: string | null;
  private key: string | null;
  private proven = false;
  private wire: Wire | null = null;
  private closed = false;
  private current: ConnectionStatus = "connecting";
  private refused: string | null = null;
  // The computer no longer gives this device host rights: it comes in as anyone else would.
  private deviceRefused = false;
  private readonly listeners = new Set<(status: ConnectionStatus) => void>();

  constructor(
    private readonly link: JoinLink,
    private readonly options: SessionOptions,
  ) {
    this.token = link.token;
    this.key = link.key;
    this.projection = options.projection ?? new Projection();
  }

  get address(): string | null {
    if (this.token === null) return null;
    return `${this.link.url}?token=${this.token}${this.key === null ? "" : `&key=${this.key}`}`;
  }

  get hostKey(): string | null {
    return this.proven ? this.key : null;
  }

  get status(): ConnectionStatus {
    return this.current;
  }

  /** Why the host last refused to let this client in; null once it did, or if it never said. */
  get refusal(): string | null {
    return this.refused;
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setStatus(status: ConnectionStatus): void {
    if (status !== this.current) {
      this.current = status;
      this.listeners.forEach((listener) => listener(status));
    }
  }

  async send(command: Command): Promise<void> {
    if (this.wire === null) {
      throw new ConnectionClosed("not connected");
    }
    await this.wire.request(command, this.token);
  }

  close(): void {
    this.closed = true;
    this.wire?.close();
  }

  async *events(): AsyncGenerator<Event> {
    let delay = INITIAL_DELAY_MS;
    while (!this.closed) {
      try {
        const wire = await Wire.open(this.link.url, this.link.room, this.key);
        try {
          if (wire.hostKey !== null) {
            this.key = wire.hostKey;
            this.proven = true;
          }
          // Whether this connection waits at the door is what the host says to its hello.
          this.projection.waiting = false;
          const hello = await this.hello(wire);
          // Closed while connecting: saying hello would let in a person nobody is there to be, spending an invite.
          if (this.closed) return;
          try {
            await wire.request(hello, null);
          } catch (error) {
            if (error instanceof CommandRejected && error.error.code === "unauthorized" && hello.type === "session.hello" && hello.device) {
              // Its token was bound to the device, so it goes too.
              this.deviceRefused = true;
              this.token = null;
              // A link with nothing else to come in with (one from remote control): the host's words are the answer.
              if (!this.link.invite && !this.link.join && !this.options.hub) throw new JoinRefused(error.error.message);
              throw new ConnectionClosed(error.error.message);
            }
            // A one-time invite was spent the first time; the room's link and a pass from the hub let this person in again.
            if (ranOut(error) && this.token !== null && (this.link.join !== null || this.options.hub)) {
              this.token = null;
              throw new ConnectionClosed("token expired");
            }
            // Set before the status changes, so a status listener reads it.
            if (error instanceof CommandRejected) this.refused = error.error.message;
            throw error;
          }
          this.refused = null;
          this.wire = wire;
          this.setStatus("online");
          delay = INITIAL_DELAY_MS;
          for await (const envelope of wire.envelopes()) {
            const event = this.absorb(envelope);
            if (event !== null) {
              yield event;
            }
          }
        } finally {
          this.wire = null;
          this.setStatus("offline");
          wire.close();
        }
      } catch (error) {
        if (error instanceof HostSilent) this.refused = error.message;
        this.setStatus("offline");
        if (error instanceof CommandRejected && FATAL.has(error.error.code)) {
          throw error;
        }
        if (!(error instanceof ConnectionClosed || error instanceof CommandRejected)) {
          throw error;
        }
      }
      if (this.closed) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, MAX_DELAY_MS);
    }
  }

  private async hello(wire: Pick<Wire, "transcript" | "hostKey">): Promise<Command> {
    const hub = this.token === null && this.options.hub ? await this.options.hub(this.link.room, this.link.url) : null;
    // Only on a sealed connection, whose handshake it signs; each time, since its token needs it.
    const known = !this.deviceRefused && wire.transcript !== null && wire.hostKey !== null && this.options.device ? await this.options.device(wire.hostKey) : null;
    const device = known !== null && wire.transcript !== null ? await proveDevice(known, wire.transcript) : null;
    return {
      type: "session.hello",
      client: this.options.client,
      name: this.options.name,
      invite: this.token === null ? this.link.invite : null,
      // Beside a token too: when that ran out, it lets the same person into an open room.
      join: this.link.join,
      // Sent only when there is one: a host from before ADR 0025 refuses a field it does not know.
      ...(hub === null ? {} : { hub }),
      ...(device === null ? {} : { device }),
      token: this.token,
      ...(this.token !== null && this.options.knock ? { knock: true } : {}),
      since: this.projection.ready ? this.projection.state.last_seq : null,
      handovers: this.projection.state.handovers,
    };
  }

  private absorb(envelope: Envelope): Event | null {
    let event: Event;
    let record;
    try {
      record = decodeRecord(envelope);
      event = record === null ? decodeEvent(envelope) : record.event;
    } catch (error) {
      if (error instanceof ProtocolError) {
        return null;
      }
      throw error;
    }
    if (record !== null) {
      return this.projection.apply(record) ? event : null;
    }
    switch (event.type) {
      case "session.pending":
        this.projection.waiting = true;
        this.projection.pairing = event.device === true;
        break;
      case "session.refused":
        throw new JoinRefused(event.reason);
      case "session.welcome":
        this.projection.waiting = false;
        this.projection.pairing = false;
        this.token = event.token;
        this.options.onWelcome?.({ room: event.room, token: event.token, key: this.key });
        this.projection.meId = event.participant.id;
        this.projection.basePolicy = event.base_policy;
        this.projection.agent = event.agent;
        this.projection.sandbox = event.sandbox ?? false;
        break;
      case "session.snapshot":
        this.projection.load(withDefaults(event.state), event.streaming, event.typing);
        break;
      default:
        this.projection.observe(event);
    }
    return event;
  }
}
