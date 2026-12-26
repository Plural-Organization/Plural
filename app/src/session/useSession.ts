import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  absorb,
  CommandRejected,
  emptyFeed,
  label,
  mentionsMe,
  parseLink,
  JoinRefused,
  ranOut,
  Projection,
  SessionClient,
  UnexpectedHost,
  withNotice,
  type BrowserAsked,
  type Command,
  type CommandOf,
  type ConnectionStatus,
  type Feed,
  type JoinLink,
  type PluginAsked,
  type SkillHit,
  type TraceFound,
  type Tone,
} from "@plural/client";
import { alertMention, alertNotice, flagTitle, mentionText } from "../lib/alert";
import { t } from "../i18n";
import type { Opening } from "~/lib/appPlace";
import { heard } from "~/i18n/heard";
import { notify } from "../state/preferences";
import { clientInfo, shell } from "../platform";
import { forgetRoom, rememberRoom, trustKey } from "../lib/saved";
import { passFor } from "../state/hub";
import { hostDevice, offeredDevice } from "../shell/computers";
import { entered, joined } from "../state/joined";
import { attachLive } from "../state/mission";
import { peopleIn, track, trackCommand } from "../lib/analytics";
import { RunClock } from "../lib/runClock";
import { modelFamily } from "../lib/analytics-schema";

// What a closed session view knew, kept for the room so that opening it again (after the host was
// stopped to make room for another, or the view was remounted) resumes from the last event
// instead of replaying the whole history and rebuilding the feed from scratch.
interface Parked {
  projection: Projection;
  feed: Feed;
  promptFiles: Record<string, string[]>;
  attachNotes: Record<string, string>;
  replied: boolean;
}
const PARKED_LIMIT = 12;
const parked = new Map<string, Parked>();

/** What a room's closed view knew, to show while its host starts again. */
export function peekParked(room: string): { feed: Feed; meId: string | null } | null {
  const known = parked.get(room);
  return known === undefined ? null : { feed: known.feed, meId: known.projection.meId };
}

/** Forgets what a room's closed view knew: the session was deleted or left. */
export function forgetParked(room: string): void {
  parked.delete(room);
}

export interface Invite {
  link: string;
  role: string;
  expiresAt: string | null;
  reusable: boolean;
}

export interface SessionView {
  /** The host's key as this connection saw it proven; null when the connection is not sealed (ADR 0037). */
  hostKey: string | null;
  /** The key of a computer that answered in the host's place. The session stopped, and the person decides. */
  stranger: string | null;
  projection: Projection;
  feed: Feed;
  connection: ConnectionStatus;
  /** Why the host last refused to let this page in. */
  refusal: string | null;
  invite: Invite | null;
  // Pictures on the board and on messages, as object URLs, by attachment id. Kept while the
  // session is open and freed when it closes.
  pictures: Record<string, string>;
  // Pictures the host would not hand out (not a picture, or gone), by attachment id.
  missing: Record<string, true>;
  // The files each prompt carried, by prompt id.
  promptFiles: Record<string, string[]>;
  // The feed's "X attached Y" notes, by note id: which attachment each one names.
  attachNotes: Record<string, string>;
  // Questions plugin commands asked this person, oldest first.
  asks: PluginAsked[];
  // The trace on screen, null while it is closed: one run's spans, and the whole session's.
  trace: Trace | null;
  // The last skills.sh search, for the details panel.
  skillHits: { query: string; hits: SkillHit[] } | null;
  // The last copy of this session the host made, for the host's app to open.
  forked: Forked | null;
  // What the agent asked to open in this app and has not been opened yet, oldest first.
  openings: Opening[];
}

export interface Forked {
  room: string;
  title: string;
  beforePromptId: string | null;
}

export interface Trace {
  run: TraceFound | null;
  session: TraceFound | null;
  // Asked and not answered yet: the panel is open and shows that it is loading.
  waiting: boolean;
  // What the panel opened on.
  tab: TraceTab;
}

/** Does what the agent asks in a page of this app, and says what came of it. */
export type AnswersBrowser = (ask: BrowserAsked) => Promise<Omit<CommandOf<"browser.answer">, "type" | "ask_id">>;

export type TraceTab = "run" | "session";

export interface Session extends SessionView {
  send: (command: Command) => void;
  /** Like send, but the caller hears whether the host took it; nothing goes to the feed. */
  request: (command: Command) => Promise<void>;
  /** Asks the agent outside the conversation, as the host (`agent.ask`); rejects with why there is no answer. */
  ask: (question: string) => Promise<string>;
  fetchPicture: (attachmentId: string) => void;
  /** A picture this app already has the bytes of (one the person just attached), so the message
   * shows it at once; the session takes over the object URL and frees it when it closes. */
  adoptPicture: (attachmentId: string, url: string) => void;
  // This participant's own address of the server the host shares, which the host hands out.
  openPreview: (previewId: string) => Promise<string>;
  /** This person's own link to the room, token included, for starting a host that takes the room over; null before they are in. */
  address: () => string | null;
  // Presence that may fail quietly: a host from an older release does not know it.
  sendPresence: (command: Command) => boolean;
  notify: (tone: Tone, text: string) => void;
  /** These were opened, or are not to be any more. */
  opened: (openings: readonly Opening[]) => void;
  lendBrowser: (answers: AnswersBrowser | null) => void;
  clearInvite: () => void;
  openTrace: (tab?: TraceTab) => void;
  closeTrace: () => void;
  answer: (askId: string, value: string | null) => void;
  close: () => void;
}

// How long a change waits for a frame before the listeners hear of it anyway (a hidden window).
const FLUSH_FALLBACK_MS = 100;
// The next words of a reply, or of a command's output, are heard of this often: the chat writes them out at its own
// pace (components/chat/smoothText.ts), so drawing the whole session for every piece would show nothing sooner.
const WORDS_EVERY_MS = 80;

export class SessionStore {
  private view: SessionView = { hostKey: null, stranger: null, projection: new Projection(), feed: emptyFeed(), connection: "connecting", refusal: null, invite: null, pictures: {}, missing: {}, promptFiles: {}, attachNotes: {}, asks: [], trace: null, skillHits: null, forked: null, openings: [] };
  private readonly asked = new Set<string>();
  /** The invites this app asked the host for and has not been given yet. */
  private readonly invites = new Set<string>();
  private replied = false;
  private readonly clock = new RunClock();
  private joined = false;
  private readonly listeners = new Set<() => void>();
  private client: SessionClient | null = null;
  private readonly previewRequests = new Map<string, { resolve: (url: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  private clearPreviewRequests(): void {
    for (const request of this.previewRequests.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("preview connection closed or changed"));
    }
    this.previewRequests.clear();
  }

  constructor(
    /** The link that was opened; after a welcome the pass it gave, with the key this host proved (ADR 0037). */
    private link: JoinLink,
    private readonly name: string,
    private readonly onFatal: (reason: string) => void,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): SessionView => this.view;

  start(): () => void {
    const entry = joined().find((item) => item.room === this.link.room);
    // The room's own link stays beside the pass, which runs out within a day of being away.
    const link = { ...this.link, join: this.link.join ?? entry?.link.join ?? null };
    const before = parked.get(this.link.room);
    parked.delete(this.link.room);
    // A room opened from a channel is entered with a pass from the hub, asked for only while there is no token.
    const channel = entry?.channel;
    this.viaChannel = channel !== undefined;
    // Through the hub a browser always offers its key: the host's own computer may pair it from the room (ADR 0039).
    const device = channel !== undefined && shell().kind === "browser" ? offeredDevice : hostDevice;
    const client = new SessionClient(link, { name: this.name, client: clientInfo(), device, knock: true, ...(before ? { projection: before.projection } : {}), ...(channel === undefined ? {} : { hub: passFor(channel) }) });
    this.client = client;
    if (before) this.replied = before.replied;
    this.update({
      projection: client.projection,
      feed: before ? before.feed : emptyFeed(),
      connection: client.status,
      refusal: null,
      hostKey: null,
      stranger: null,
      invite: null,
      asks: [],
      ...(before ? { promptFiles: before.promptFiles, attachNotes: before.attachNotes } : {}),
    });
    const off = client.onStatus((connection) => {
      if (connection !== "online") {
        this.clearPreviewRequests();
        // The answer goes to the connection that asked.
        for (const id of [...this.questions.keys()]) this.answered(id, "", "The connection was lost before the agent answered.");
        // A picture fetch may have been lost with the socket. The feed asks again after the reconnect; that
        // retry is not a duplicate request.
        this.asked.clear();
      }
      this.update({ connection, refusal: client.refusal });
    });
    let alive = true;
    void (async () => {
      try {
        for await (const event of client.events()) {
          if (!alive) {
            return;
          }
          if (event.type === "session.welcome") {
            if (this.browser !== null) this.offerBrowser();
            this.clock.welcomed();
            this.link = { url: this.link.url, room: this.link.room, invite: null, token: event.token, join: this.link.join, key: client.hostKey ?? this.link.key };
            this.update({ hostKey: client.hostKey });
            // A session this computer hosts opens by its own link: its pass would only push out one of a joined session.
            if (event.participant.role !== "host" || joined().some((item) => item.room === this.link.room)) rememberRoom(this.link, event.token, this.name);
            else if (this.link.key !== null) trustKey(this.link.room, this.link.key);
            entered(this.link.room);
            if (!this.joined && event.participant.role !== "host") {
              this.joined = true;
              track("room_joined", { role: event.participant.role, via: "link" });
            }
          }
          // A prompt the host's own rule counts as a guest's: a participant wrote it, or the host approved their proposal.
          if (event.type === "prompt.accepted" && client.projection.me?.role === "host" && (event.provenance.origin === "proposal" || event.provenance.initiator_role !== "host") && firstOf(GUEST_PROMPTED, this.link.room)) {
            track("guest_prompted", { people: peopleIn(client.projection) });
          }
          if (event.type === "chat.posted" && mentionsMe(event, client.projection.meId)) {
            const author = client.projection.state.participants[event.author_id];
            const who = author ? label(client.projection.state, author) : t("someone");
            alertMention(who, event.to !== null);
            // A system alert too, so a mention is seen with the window behind others; the sound is alertMention's.
            notify(mentionText(who, event.to !== null), event.text.slice(0, 200), undefined, true);
          }
          if (event.type === "host.handover_offered" && event.participant_id === client.projection.meId) {
            // The host's seat is offered to this person: a notice they cannot miss, in the room and in the tab.
            alertNotice(t("The host is offered to you"));
          }
          if (client.projection.me?.role === "host") {
            if (event.type === "participant.joined" && event.participant.id !== client.projection.meId) {
              alertNotice(t("{name} joined", { name: label(client.projection.state, event.participant) }));
              track("guest_joined", { people: peopleIn(client.projection) });
            } else if (event.type === "join.requested" || event.type === "approval.requested") {
              // The agent's sound for what waits is useAgentSounds' (state/agentSounds.ts); the tab still says so.
              flagTitle(t("A request needs your attention"));
            } else if (event.type === "access.requested" || event.type === "briefing.requested" || event.type === "proposal.created") {
              alertNotice(t("A request needs your attention"));
            }
          }
          if (event.type === "agent.answered") {
            this.answered(event.request_id, event.text, event.problem ?? null);
            continue;
          }
          if (event.type === "plugin.asked") {
            this.update({ asks: [...this.view.asks, event] });
            continue;
          }
          if (event.type === "app.asked") {
            this.update({ openings: [...this.view.openings, { ask: event, at: Date.now() }] });
            continue;
          }
          if (event.type === "browser.asked") {
            // Answered from here, as a session that is not on screen draws nothing.
            const answered = this.browser?.(event);
            void answered?.then((answer) => client.send({ type: "browser.answer", ask_id: event.ask_id, ...answer })).catch(() => undefined);
            continue;
          }
          if (event.type === "trace.found") {
            // An answer opens the trace; a run's answer and the session's each keep their place.
            // An answer that comes after the panel was closed stays closed.
            const shown = this.view.trace;
            if (shown !== null) this.update({ trace: event.run_id === null ? { ...shown, session: event, waiting: false } : { ...shown, run: event, waiting: false } });
            continue;
          }
          if (event.type === "plugin.notified") {
            this.notify("accent", `/${event.command}: ${event.text}`);
            continue;
          }
          if (event.type === "preview.changed") this.clearPreviewRequests();
          if (event.type === "preview.opened") {
            const request = this.previewRequests.get(event.preview_id);
            if (request) {
              clearTimeout(request.timer);
              this.previewRequests.delete(event.preview_id);
              try {
                request.resolve(previewUrl(this.link.url, event.path));
              } catch (error) {
                request.reject(error instanceof Error ? error : new Error(String(error)));
              }
            }
            continue;
          }
          if (event.type === "attachment.data") {
            if (this.view.pictures[event.attachment_id] !== undefined) continue;
            const bytes = Uint8Array.from(atob(event.content_b64), (char) => char.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: event.media_type }));
            this.update({ pictures: { ...this.view.pictures, [event.attachment_id]: url } });
            continue;
          }
          if (event.type === "prompt.accepted" && event.attachments.length > 0) {
            this.update({ promptFiles: { ...this.view.promptFiles, [event.prompt_id]: event.attachments } });
          }
          if (event.type === "session.snapshot") {
            // A host from 0.3.0 on names each prompt's files in its history.
            const carried: Record<string, string[]> = {};
            for (const entry of event.state.transcript as (typeof event.state.transcript[number] & { attachments?: string[] })[]) {
              if (entry.kind === "prompt" && entry.attachments !== undefined && entry.attachments.length > 0) carried[entry.id] = entry.attachments;
            }
            this.update({ promptFiles: { ...carried, ...this.view.promptFiles } });
          }
          if (event.type === "session.forked") {
            this.update({ forked: { room: event.room, title: event.title, beforePromptId: event.before_prompt_id ?? null } });
            continue;
          }
          if (event.type === "skills.found") {
            this.update({ skillHits: { query: event.query, hits: event.hits } });
            continue;
          }
          // Counted once, by the host's app: the agent's first reply this app saw in the session.
          if (event.type === "message.ended" && event.text.trim() !== "" && !this.replied && client.projection.me?.role === "host") {
            this.replied = true;
            if (firstReply(this.link.room)) track("agent_replied");
          }
          // Counted by the host's app, as the replies are.
          if (event.type === "run.started") this.clock.begin(event.run_id);
          if (event.type === "run.ended") {
            const seconds = this.clock.end(event.run_id);
            if (client.projection.me?.role === "host") track("agent_run_ended", { result: event.reason, model_family: modelFamily(client.projection.state.agent), people: peopleIn(client.projection), ...(seconds === null ? {} : { seconds }) });
          }
          if (event.type === "invite.created" && this.invites.delete(event.client_request_id ?? "")) {
            this.update({ invite: { link: event.link, role: event.role, expiresAt: event.expires_at, reusable: event.reusable } });
          }
          const feed = absorb(this.view.feed, event, client.projection);
          const note = feed.items.at(-1);
          if (event.type === "attachment.added" && note?.kind === "notice") {
            this.update({ feed, attachNotes: { ...this.view.attachNotes, [note.id]: event.attachment.id } });
          } else {
            this.update({ feed }, event.type === "message.delta" || event.type === "tool.output");
          }
        }
      } catch (error) {
        if (alive) {
          this.fail(error);
        }
      }
    })();
    return () => {
      alive = false;
      off();
      this.clearPreviewRequests();
      client.close();
      if (client.projection.ready && !this.fatal) {
        parked.set(this.link.room, { projection: client.projection, feed: this.view.feed, promptFiles: this.view.promptFiles, attachNotes: this.view.attachNotes, replied: this.replied });
        const oldest = parked.keys().next().value;
        if (parked.size > PARKED_LIMIT && oldest !== undefined) parked.delete(oldest);
      }
      // The pictures go with the session: nothing keeps their bytes once it closes.
      Object.values(this.view.pictures).forEach((url) => URL.revokeObjectURL(url));
      this.asked.clear();
      this.view = { ...this.view, pictures: {}, missing: {} };
    };
  }

  readonly send = (command: Command): void => {
    if (this.client === null) {
      this.notify("warn", "not connected yet");
      return;
    }
    const projection = this.client.projection;
    // An invite this app asked for is the one it copies; the host also sends one on its own, after resetting the links.
    if (command.type === "invite.create") {
      const id = crypto.randomUUID();
      this.invites.add(id);
      command = { ...command, client_request_id: id };
    }
    this.client
      .send(command)
      .then(() => trackCommand(command, projection))
      .catch((error: unknown) => {
        const text = messageOf(error);
        // Every command is refused from then on: said once, at the end, with no count.
        if (ranOut(error)) this.update({ feed: { ...this.view.feed, items: this.view.feed.items.filter((item) => item.kind !== "notice" || item.text !== text) } });
        this.notify("danger", text);
      });
  };

  readonly request = (command: Command): Promise<void> => {
    if (this.client === null) return Promise.reject(new Error("not connected yet"));
    const projection = this.client.projection;
    return this.client.send(command).then(
      () => trackCommand(command, projection),
      (error: unknown) => {
        throw new Error(messageOf(error));
      },
    );
  };

  private readonly questions = new Map<string, { resolve: (text: string) => void; reject: (error: Error) => void }>();

  readonly ask = (question: string): Promise<string> => {
    const id = crypto.randomUUID();
    const answer = new Promise<string>((resolve, reject) => this.questions.set(id, { resolve, reject }));
    this.request({ type: "agent.ask", request_id: id, question }).catch((error: Error) => this.answered(id, "", error.message));
    return answer;
  };

  private answered(id: string, text: string, problem: string | null): void {
    const question = this.questions.get(id);
    this.questions.delete(id);
    if (problem === null) question?.resolve(text);
    else question?.reject(new Error(problem));
  }

  private presence = true;

  readonly sendPresence = (command: Command): boolean => {
    if (this.client === null || !this.presence || this.view.connection !== "online") {
      return false;
    }
    this.client.send(command).catch((error: unknown) => {
      // Commands are checked before they leave, so "invalid" here means the host does not know the command.
      if (error instanceof CommandRejected && error.error.code === "invalid") {
        this.presence = false;
      }
    });
    return true;
  };

  // Each picture is asked for once; a failed ask may be retried after a reconnect.
  readonly fetchPicture = (attachmentId: string): void => {
    if (this.client === null || this.asked.has(attachmentId) || this.view.pictures[attachmentId] || this.view.connection !== "online") {
      return;
    }
    this.asked.add(attachmentId);
    this.client.send({ type: "attachment.fetch", attachment_id: attachmentId }).catch((error: unknown) => {
      // A refusal is final (not a picture, or gone); a dropped connection may be asked again.
      if (error instanceof CommandRejected) this.update({ missing: { ...this.view.missing, [attachmentId]: true } });
      else this.asked.delete(attachmentId);
    });
  };

  readonly adoptPicture = (attachmentId: string, url: string): void => {
    const known = this.view.pictures[attachmentId];
    if (known === url) return;
    if (known !== undefined) URL.revokeObjectURL(known);
    this.asked.add(attachmentId);
    this.update({ pictures: { ...this.view.pictures, [attachmentId]: url } });
  };

  readonly openPreview = (previewId: string): Promise<string> => {
    const client = this.client;
    if (!client || this.view.connection !== "online") return Promise.reject(new Error("preview is offline"));
    this.previewRequests.get(previewId)?.reject(new Error("preview asked again"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.previewRequests.delete(previewId);
        reject(new Error("the host did not answer about the preview"));
      }, 15000);
      this.previewRequests.set(previewId, { resolve, reject, timer });
      client.send({ type: "preview.open", preview_id: previewId }).catch((error: unknown) => {
        clearTimeout(timer);
        this.previewRequests.delete(previewId);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  };

  readonly notify = (tone: Tone, text: string): void => this.update({ feed: withNotice(this.view.feed, tone, text) });

  readonly opened = (openings: readonly Opening[]): void => this.update({ openings: this.view.openings.filter((opening) => !openings.includes(opening)) });

  private browser: AnswersBrowser | null = null;

  /** This app's browser is there for the agent of this session, which its host runs on this computer (ADR 0065). */
  readonly lendBrowser = (answers: AnswersBrowser | null): void => {
    const first = this.browser === null;
    this.browser = answers;
    if (answers !== null && first && this.view.connection === "online") this.offerBrowser();
  };

  private offerBrowser(): void {
    // A host from an older release does not know it, and has no use for it.
    void this.client?.send({ type: "browser.offer" }).catch(() => undefined);
  }

  readonly clearInvite = (): void => this.update({ invite: null });

  // The panel opens at once and fills in when the host answers.
  readonly openTrace = (tab: TraceTab = "run"): void => {
    this.update({ trace: { run: null, session: null, waiting: true, tab } });
    this.send({ type: "trace.get", run_id: null, everything: tab === "session" });
  };

  readonly closeTrace = (): void => this.update({ trace: null });

  readonly answer = (askId: string, value: string | null): void => {
    this.update({ asks: this.view.asks.filter((ask) => ask.ask_id !== askId) });
    this.client?.send({ type: "plugin.answer", ask_id: askId, value }).catch(() => undefined);
  };

  readonly close = (): void => this.client?.close();

  readonly address = (): string | null => this.client?.address ?? null;

  private update(changes: Partial<SessionView>, words = false): void {
    // The view is current at once (callers read it back); only the listeners wait for the next frame.
    this.view = { ...this.view, ...changes };
    const pending = this.flushing;
    // Anything but words does not wait for them.
    if (pending !== null && (words || pending.kind === "frame")) return;
    if (pending !== null) clearTimeout(pending.timer);
    const wait = words ? this.flushedAt + WORDS_EVERY_MS - performance.now() : 0;
    if (wait > 0) {
      this.flushing = { kind: "words", timer: setTimeout(this.flush, wait) };
      return;
    }
    // Many events can come in one frame: one render per frame. A hidden window gets no
    // frames, so a timer stands in and mission control and the tray still hear of the change.
    this.flushing = { kind: "frame", frame: typeof requestAnimationFrame === "function" ? requestAnimationFrame(this.flush) : null, timer: setTimeout(this.flush, FLUSH_FALLBACK_MS) };
  }

  private readonly flush = (): void => {
    if (this.flushing === null) return;
    if (this.flushing.kind === "frame" && this.flushing.frame !== null) cancelAnimationFrame(this.flushing.frame);
    clearTimeout(this.flushing.timer);
    this.flushing = null;
    this.flushedAt = performance.now();
    this.listeners.forEach((listener) => listener());
  };

  private flushing: { kind: "words"; timer: ReturnType<typeof setTimeout> } | { kind: "frame"; frame: number | null; timer: ReturnType<typeof setTimeout> } | null = null;
  private flushedAt = -WORDS_EVERY_MS;

  private fatal = false;
  private viaChannel = false;

  private fail(error: unknown): void {
    this.fatal = true;
    if (error instanceof UnexpectedHost) {
      // The room stays, with the key it is known by: forgetting it here would take the next key on trust.
      this.update({ stranger: error.key });
      return;
    }
    // The pass is kept when it only ran out, also when the knock that followed brought nothing: it says who comes back.
    const kept = ranOut(error) || (error instanceof JoinRefused && this.view.projection.waiting);
    if (!kept && error instanceof CommandRejected && (error.error.code === "unauthorized" || error.error.code === "forbidden")) {
      forgetRoom(this.link.room);
    }
    this.onFatal(error instanceof CommandRejected ? describe(error, this.viaChannel) : messageOf(error));
  }
}

// The host answers with a path on the relay the session runs on, next to the room's own address.
export function previewUrl(roomUrl: string, path: string): string {
  const base = new URL(roomUrl.replace(/[^/]*$/, ""));
  base.protocol = base.protocol === "wss:" ? "https:" : "http:";
  const url = new URL(path, base);
  // The path comes from the host. Anything but a page on the relay itself (another site, a
  // javascript: or data: address) would run in this window's frame, so it is refused.
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== base.origin || url.origin === window.location.origin) {
    throw new Error("the host sent a preview address outside its relay");
  }
  return url.toString();
}

/** The link a session hosted here is open by. The host's own link carries a pass that is renewed twice a day: a session that is
 * open goes on with the pass it has, and the newest link opens it once it ended, or when it has another address or host. */
export function openedBy(opened: string, newest: string, ended: boolean): string {
  const [before, now] = [parseLink(opened), parseLink(newest)];
  return !ended && before.url === now.url && before.key === now.key ? opened : newest;
}

/**
 * `live` false (the view is hidden): the connection, the feed and the alerts keep running in the
 * store, but this component stops rendering for each event. It shows what it last showed and
 * catches up with one render when it comes back.
 */
export function useSession(link: JoinLink, name: string, onFatal: (reason: string) => void, live = true): Session {
  const [store] = useState(() => new SessionStore(link, name, onFatal));
  const shown = useRef<SessionView>(store.snapshot());
  const subscribe = useCallback((listener: () => void) => (live ? store.subscribe(listener) : () => undefined), [store, live]);
  const snapshot = useCallback(() => {
    if (live) shown.current = store.snapshot();
    return shown.current;
  }, [store, live]);
  const view = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    const stop = store.start();
    // Mission control and the tray read this session through the same connection.
    const detach = attachLive(link.room, store);
    return () => {
      detach();
      stop();
    };
  }, [store]);
  return { ...view, send: store.send, request: store.request, ask: store.ask, fetchPicture: store.fetchPicture, adoptPicture: store.adoptPicture, openPreview: store.openPreview, sendPresence: store.sendPresence, notify: store.notify, opened: store.opened, lendBrowser: store.lendBrowser, clearInvite: store.clearInvite, openTrace: store.openTrace, closeTrace: store.closeTrace, answer: store.answer, close: store.close, address: store.address };
}

// The sessions whose first reply was counted, on this computer only, so reopening one counts nothing.
const REPLIED = "plural.desktop.replied";
const GUEST_PROMPTED = "plural.desktop.guest-prompted";

/** Whether this is the first time `key` sees the room on this computer; the room stays in local storage only. */
function firstOf(key: string, room: string): boolean {
  try {
    const seen = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    const rooms = Array.isArray(seen) ? seen.filter((item): item is string => typeof item === "string") : [];
    if (rooms.includes(room)) return false;
    localStorage.setItem(key, JSON.stringify([room, ...rooms].slice(0, 500)));
    return true;
  } catch {
    return true;
  }
}

function firstReply(room: string): boolean {
  return firstOf(REPLIED, room);
}

export function messageOf(error: unknown): string {
  // On an open connection: a host from 0.4.15 on renews its token in time; an older one may not.
  if (ranOut(error)) return t("Your sign-in to this session has expired. Open the session again.");
  if (error instanceof CommandRejected) {
    // An older host does not know a newer command and answers with its validation dump.
    if (error.error.code === "invalid" && error.error.message.includes("does not match any of the expected tags")) {
      return t("The host runs an older Plural that does not have this yet. Run the host from a newer version.");
    }
    const changed = /^(\S+) has changed since it was shown;/.exec(error.error.message);
    if (changed) return t("The configuration of {name} has changed since you saw it, so it was not turned on. Look at what it runs now, then turn it on again.", { name: changed[1]! });
    return heard(error.error.message);
  }
  return heard(error instanceof Error ? error.message : String(error));
}

// The host words a refusal for any client, a terminal's line among them.
function asSentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return t("The host did not let you in.");
  return `${trimmed[0]!.toUpperCase()}${trimmed.slice(1)}${/[.!?。]$/.test(trimmed) ? "" : "."}`;
}

function describe(error: CommandRejected, viaTeam: boolean): string {
  // Someone joining through a team holds no invite, and a knock is answered in the host's words: the host says what is really wrong.
  if (error instanceof JoinRefused) return asSentence(heard(error.error.message));
  if (viaTeam && (error.error.code === "unauthorized" || error.error.code === "forbidden")) {
    return heard(error.error.message);
  }
  switch (error.error.code) {
    case "unauthorized":
      return t("This link no longer works: it expired or the host reset it. Ask the host for a new one.");
    case "forbidden":
      return t("The host removed you from this room.");
    case "version_mismatch":
      return t("The host runs a different version of Plural. Update one side and try again.");
    default:
      return heard(error.error.message);
  }
}
