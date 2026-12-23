import { withDefaults } from "./reduce";
import { decodeEvent, decodeRecord, ProtocolError } from "./decode";
import type { JoinLink } from "./link";
import { Projection } from "./projection";
import type { ClientInfo, Command, Envelope, ErrorCode, Event, HubProof } from "./protocol";
import { type DeviceKey, proveDevice } from "./device-proof";
import { CommandRejected, ConnectionClosed, hostAway, HostSilent, JoinRefused, noRoom, ranOut, Wire } from "./wire";

const INITIAL_DELAY_MS = 250;
const MAX_DELAY_MS = 2000;
// A computer that is away may be so for days, and the relay counts every knock from this network.
const AWAY_MAX_DELAY_MS = 15_000;
// With no place in the room everybody waits for one: rarely, and not all at the same moment.
const NO_ROOM_DELAY_MS = 10_000;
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
  // The ways in that were not refused yet, tried in this order; the room's link and a pass from the hub come after them.
  private invite: string | null;
  private token: string | null;
  private back: string | null;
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
    this.invite = link.invite;
    this.token = link.token;
    this.back = link.back ?? null;
    // A room's link only asks the host, so a pass goes before it.
    if (this.invite === null && this.token === null) this.goBack();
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
      let longest = MAX_DELAY_MS;
      try {
        const wire = await Wire.open(this.link.url, this.link.room, this.key);
        try {
          if (wire.hostKey !== null) {
            this.key = wire.hostKey;
            this.proven = true;
          }
          // Whether this connection waits at the door is what the host says to its hello.
          this.projection.waiting = false;
          // Nor is it told who stopped typing while this was away; the host says who types now.
          this.projection.typing.clear();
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
            if (error instanceof CommandRejected && error.error.code === "unauthorized" && this.another(error)) throw new ConnectionClosed(error.error.message);
            // Set before the status changes, so a status listener reads it.
            this.refused = error instanceof CommandRejected ? error.error.message : (noRoom(error) ?? this.refused);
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
        if (hostAway(error)) longest = AWAY_MAX_DELAY_MS;
        const full = noRoom(error);
        if (full !== null) {
          this.refused = full;
          delay = NO_ROOM_DELAY_MS * (1 + Math.random());
        }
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
      delay = Math.min(delay * 2, longest);
    }
  }

  private goBack(): void {
    this.invite = null;
    this.token = this.back;
    this.back = null;
  }

  /** Whether there is another way in than the one just refused. */
  private another(refusal: CommandRejected): boolean {
    if (this.back !== null) {
      this.goBack();
      return true;
    }
    // Somebody the host removed knocks again only by a link they have just opened.
    const knocks = this.link.join !== null && (ranOut(refusal) || this.link.back !== undefined);
    if (this.token === null || !(knocks || this.options.hub)) return false;
    this.token = null;
    return true;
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
      invite: this.invite,
      // Beside a token too: when that ran out, it lets the same person into an open room.
      join: this.link.join,
      // Sent only when there is one: a host from before ADR 0025 refuses a field it does not know.
      ...(hub === null ? {} : { hub }),
      ...(device === null ? {} : { device }),
      token: this.token,
      ...(this.token !== null && this.options.knock ? { knock: true } : {}),
      // Without a token it may be somebody else who comes in now: they get the whole state.
      since: this.token !== null && this.projection.ready ? this.projection.state.last_seq : null,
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
        this.invite = null;
        this.back = null;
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
