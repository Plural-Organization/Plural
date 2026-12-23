// What every session this app hosts or joined is doing, for mission control, the tray and the
// quick prompt. A session open in the window already has a connection, so its store is borrowed;
// any other gets one light watcher that keeps the state and nothing else. One connection per
// session either way, closed when the session goes away.
import { useSyncExternalStore } from "react";
import { trackCommand } from "~/lib/analytics";
import { rememberRoom } from "~/lib/saved";
import { clientInfo } from "~/platform";
import { hostDevice } from "~/shell/computers";
import {
  approvalAskedBy,
  approverRequests,
  compactionPoint,
  contextShare,
  displayName,
  isApprover,
  kindOf,
  Projection,
  questionsFor,
  SessionClient,
  type ApprovalDecision,
  type ApprovalView,
  type Command,
  type ConnectionStatus,
  type Event,
  type Feed,
  type JoinLink,
  type JoinRequestView,
  type Participant,
  type QuestionView,
  type TranscriptEntry,
  type ToolCallView,
} from "@plural/client";

/** A session to keep an eye on, as the app knows it. */
export interface Target {
  room: string;
  kind: "hosted" | "joined";
  /** How to connect now, asked for at each try as a pass is renewed; null when connecting would spend a single-use invite. */
  link: () => JoinLink | null;
  name: string;
  title: string;
  /** The project folder of a hosted session, the host's name of a joined one. */
  place: string;
  updatedAt: number;
}

export interface Doing {
  text: string;
  thing: string;
}

export type Status = "approval" | "question" | "join" | "running" | "idle" | "offline" | "connecting";

/** An approval as a card shows it, away from its session. */
export interface CardApproval extends ApprovalView {
  /** Whose prompt started the run, or null when it is the host's own. */
  askedBy: string | null;
}

export interface Card {
  room: string;
  kind: "hosted" | "joined";
  title: string;
  place: string;
  status: Status;
  /** What the agent does right now, as an English template ("Editing {thing}") and its value. Null when it is not running. */
  doing: Doing | null;
  people: Participant[];
  /** Approvals this person may answer: all of them for the host, those of others for a named approver, none for a guest. */
  approvals: CardApproval[];
  /** Approvals waiting for someone else, the host as a rule. */
  waitingOnHost: number;
  questions: QuestionView[];
  /** People knocking to be let in; only the host is told of them. */
  joins: JoinRequestView[];
  isHost: boolean;
  lastActivity: number;
  /** How full the agent's context is, 0..1, or null before the first prompt. */
  context: number | null;
  /** The latest prompt, shown while the session is idle. */
  lastPrompt: string | null;
  /** The agent's run, if one goes on, and whether this person started it. */
  run: { id: string; mine: boolean } | null;
}

/** A borrowed session store (src/session/useSession.ts). */
export interface LiveSource {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => { projection: Projection; feed: Feed; connection: ConnectionStatus };
  send: (command: Command) => void;
  /** Sends and settles with the host's answer: rejects with its reason when it refuses. */
  request: (command: Command) => Promise<void>;
}

interface Watcher {
  client: SessionClient;
  tool: ToolCallView | null;
  status: ConnectionStatus;
  stop: () => void;
}

let targets: Target[] = [];
const live = new Map<string, { source: LiveSource; off: () => void }>();
const watchers = new Map<string, Watcher>();
const touched = new Map<string, number>();
const listeners = new Set<() => void>();
let cards: Card[] = [];
// Dev only: the cards of lib/demo.ts in place of live ones.
let fixed: Card[] | null = null;

export function showFixedCards(list: Card[]): void {
  fixed = list;
  flush();
}

// A streaming agent sends many events a second, and every card change redraws the app around it.
const FLUSH_MS = 150;
const ACTIVITY_STEP = 10_000;
let timer: ReturnType<typeof setTimeout> | null = null;

// Each card's serialized form at the last flush: a card that did not change keeps its object, and when none changed
// nobody is woken. Every token of a streaming agent ends up here, and the whole app listens.
let written = new Map<string, string>();

function flush(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const previous = new Map(cards.map((card) => [card.room, card]));
  const texts = new Map<string, string>();
  const next = (fixed ?? targets.map(cardOf)).map((card) => {
    const text = JSON.stringify(card);
    texts.set(card.room, text);
    const before = previous.get(card.room);
    return before !== undefined && written.get(card.room) === text ? before : card;
  });
  written = texts;
  if (next.length === cards.length && next.every((card, index) => card === cards[index])) return;
  cards = next;
  listeners.forEach((listener) => listener());
}

function changed(): void {
  // Cards are worked out at most every FLUSH_MS; a timer, not a frame, so the tray stays current while the window is hidden.
  if (timer === null) timer = setTimeout(flush, FLUSH_MS);
}

/** The app says which sessions exist; watchers start and stop to match. */
export function setTargets(next: Target[]): void {
  targets = next;
  const rooms = new Set(next.map((target) => target.room));
  for (const [room, watcher] of watchers) {
    if (!rooms.has(room)) {
      watcher.stop();
      watchers.delete(room);
    }
  }
  for (const target of next) ensureWatcher(target);
  changed();
}

/** A session view mounted: its connection serves mission control too. */
export function attachLive(room: string, source: LiveSource): () => void {
  live.get(room)?.off();
  const watcher = watchers.get(room);
  if (watcher) {
    watcher.stop();
    watchers.delete(room);
  }
  const off = source.subscribe(() => {
    touched.set(room, Date.now());
    changed();
  });
  live.set(room, { source, off });
  changed();
  return () => {
    if (live.get(room)?.source !== source) return;
    off();
    live.delete(room);
    // A view that remounts at once (React's strict mode, a key change) takes the room back first.
    setTimeout(() => {
      const target = targets.find((item) => item.room === room);
      if (target) ensureWatcher(target);
      changed();
    }, 400);
    changed();
  };
}

/** A refused watcher tries again after this long, doubling up to the cap. */
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

function ensureWatcher(target: Target): void {
  const first = target.link();
  if (live.has(target.room) || watchers.has(target.room) || first === null) return;
  const connect = (link: JoinLink) =>
    new SessionClient(link, {
      name: target.name,
      client: clientInfo(),
      device: hostDevice,
      // The host renews a pass on the connection that is open, which is this one while nobody opens the session.
      onWelcome: ({ room, token, key }) => {
        if (target.kind === "joined") rememberRoom({ room, url: link.url, key }, token, target.name);
      },
    });
  const watcher: Watcher = { client: connect(first), tool: null, status: "connecting", stop: () => undefined };
  let alive = true;
  let off: () => void = () => undefined;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let delay = RETRY_FIRST_MS;
  watcher.stop = () => {
    alive = false;
    if (retry !== null) clearTimeout(retry);
    off();
    watcher.client.close();
  };
  watchers.set(target.room, watcher);
  const run = async () => {
    const client = watcher.client;
    watcher.status = client.status;
    off = client.onStatus((status) => {
      watcher.status = status;
      // A good connection resets the wait for the next refusal.
      if (status === "online") delay = RETRY_FIRST_MS;
      changed();
    });
    try {
      for await (const event of client.events()) {
        if (!alive) return;
        follow(watcher, event);
        // Typing, a cursor or a selection changes no card: only other events are worked out again.
        if (event.type !== "participant.typing" && event.type !== "participant.cursor" && event.type !== "participant.selected") {
          touched.set(target.room, Date.now());
          changed();
        }
      }
    } catch {
      // The room refused the watcher (a host restarting, a newer version, a pass not valid yet).
      // It shows offline, and tries again with a growing wait; opening the session shows why.
      off();
      client.close();
      watcher.status = "offline";
      watcher.tool = null;
      changed();
      if (!alive) return;
      retry = setTimeout(() => {
        retry = null;
        if (!alive) return;
        watcher.client = connect(target.link() ?? first);
        void run();
      }, delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    }
  };
  void run();
}

function follow(watcher: Watcher, event: Event): void {
  if (event.type === "tool.started") watcher.tool = event.call;
  else if (event.type === "tool.ended" && watcher.tool?.id === event.call_id) watcher.tool = null;
  else if (event.type === "run.ended" || event.type === "session.snapshot") watcher.tool = null;
}

function cardOf(target: Target): Card {
  const borrowed = live.get(target.room)?.source.snapshot();
  const watcher = watchers.get(target.room);
  const projection = borrowed?.projection ?? watcher?.client.projection ?? null;
  const connection: ConnectionStatus | null = borrowed?.connection ?? watcher?.status ?? null;
  const base: Card = {
    room: target.room,
    kind: target.kind,
    title: target.title,
    place: target.place,
    status: "offline",
    doing: null,
    people: [],
    approvals: [],
    waitingOnHost: 0,
    questions: [],
    joins: [],
    isHost: target.kind === "hosted",
    // To the 10 s: the cards say "a minute ago", and a card that moved on every token would redraw the app on each.
    lastActivity: Math.max(target.updatedAt, Math.floor((touched.get(target.room) ?? 0) / ACTIVITY_STEP) * ACTIVITY_STEP),
    context: null,
    lastPrompt: null,
    run: null,
  };
  if (projection === null || connection === null) return base;
  if (!projection.ready) return { ...base, status: connection === "offline" ? "offline" : "connecting" };
  const state = projection.state;
  const isHost = projection.me?.role === "host";
  const all = Object.values(state.approvals);
  const mine = isHost ? all : isApprover(state, projection.meId) ? approverRequests(state, projection.meId).flatMap((request) => (request.kind === "approval" ? [request.approval] : [])) : [];
  const approvals = mine.map((approval): CardApproval => ({ ...approval, askedBy: approvalAskedBy(state, approval) }));
  const questions = questionsFor(state, projection.meId);
  const joins = Object.values(state.join_requests);
  const tool = borrowed ? runningTool(borrowed.feed) : (watcher?.tool ?? null);
  const running = state.run !== null;
  const status: Status =
    connection === "offline" ? "offline" : approvals.length > 0 ? "approval" : questions.length > 0 ? "question" : joins.length > 0 ? "join" : running ? "running" : "idle";
  return {
    ...base,
    status,
    doing: running ? doing(projection, tool, all.length > 0) : null,
    people: Object.values(state.participants).filter((person) => person.role !== "viewer" || person.connected),
    approvals,
    waitingOnHost: all.length - approvals.length,
    questions,
    joins,
    isHost,
    context: state.context && state.context.tokens > 0 && compactionPoint(state.context) > 0 ? contextShare(state.context) : null,
    lastPrompt: lastPrompt(state.transcript),
    run: state.run ? { id: state.run.id, mine: state.run.provenance.initiator_id === projection.meId } : null,
  };
}

/** The latest prompt as the chat shows it. That a command left running has ended (`job`) nobody asked. */
export function lastPrompt(transcript: Pick<TranscriptEntry, "kind" | "text" | "via" | "display">[]): string | null {
  for (let index = transcript.length - 1; index >= 0; index--) {
    const { kind, via, display, text } = transcript[index]!;
    const shown = (display || text).trim();
    if (kind === "prompt" && via !== "job" && shown) return shown.split("\n")[0]!.slice(0, 200);
  }
  return null;
}

function runningTool(feed: Feed): ToolCallView | null {
  const last = feed.items.at(-1);
  return last?.kind === "tool" && last.status === "running" ? last.call : null;
}

const VERBS: Record<string, string> = {
  bash: "Running {thing}",
  read: "Reading {thing}",
  edit: "Editing {thing}",
  write: "Writing {thing}",
  list: "Looking in {thing}",
  search: "Searching for {thing}",
};

function doing(projection: Projection, tool: ToolCallView | null, approval: boolean): Doing {
  if (approval) return { text: "Waiting for approval", thing: "" };
  if (projection.compacting !== null) return { text: "Compacting the context", thing: "" };
  if (tool !== null) return toolLine(tool);
  if (Object.keys(projection.streaming).length > 0) return { text: "Writing", thing: "" };
  return { text: "Thinking", thing: "" };
}

/** "Editing {thing}" with "app.ts", "Running {thing}" with "npm test": a tool call in a few words. */
export function toolLine(call: ToolCallView): Doing {
  const verb = VERBS[kindOf(call.name)];
  const thing = shortSubject(call.subject);
  if (verb && thing) return { text: verb, thing };
  return { text: "{thing}", thing: thing ? `${displayName(call.name)} ${thing}` : displayName(call.name) };
}

function shortSubject(subject: string): string {
  const first = subject.split("\n")[0]?.trim() ?? "";
  // A path reads by its file name; a command by its start.
  const name = /^[~./]?[\w./-]+$/.test(first) && first.includes("/") ? (first.split("/").pop() ?? first) : first;
  return name.length > 48 ? `${name.slice(0, 47)}…` : name;
}

function sender(room: string): ((command: Command) => Promise<void>) | null {
  const borrowed = live.get(room);
  // Both wait for the host's acknowledgement, so a refusal reaches whoever asked.
  if (borrowed) return (command) => borrowed.source.request(command);
  const watcher = watchers.get(room);
  return watcher ? (command) => watcher.client.send(command).then(() => trackCommand(command, watcher.client.projection)) : null;
}

export async function respond(room: string, approvalId: string, decision: ApprovalDecision): Promise<void> {
  const send = sender(room);
  if (send === null) throw new Error("not connected");
  await send({ type: "approval.respond", approval_id: approvalId, decision });
  // The answered approval leaves its card now, not a flush later, so it cannot be answered twice.
  flush();
}

export async function decideJoin(room: string, requestId: string, decision: Extract<Command, { type: "join.decide" }>["decision"]): Promise<void> {
  const send = sender(room);
  if (send === null) throw new Error("not connected");
  await send({ type: "join.decide", request_id: requestId, decision });
  flush();
}

/** How to connect to a session this app hosts or joined, or null when connecting would spend a single-use invite. */
export const linkOf = (room: string): JoinLink | null => targets.find((target) => target.room === room)?.link() ?? null;

/** Any command to a session this app is connected to; a refusal reaches the caller. */
export async function sendTo(room: string, command: Command): Promise<void> {
  const send = sender(room);
  if (send === null) throw new Error("not connected");
  await send(command);
}

export async function sendPrompt(room: string, text: string): Promise<void> {
  const send = sender(room);
  if (send === null) throw new Error("not connected");
  await send({ type: "prompt.submit", text, delivery: "now" });
}

export function missionCards(): Card[] {
  return cards;
}

export function useMission(): Card[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cards,
  );
}

const ORDER: Record<Status, number> = { approval: 0, question: 1, join: 2, running: 3, connecting: 4, idle: 5, offline: 6 };

export function sortCards(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.lastActivity - a.lastActivity);
}

/** Sorted by status, each card keeping the place it had when first shown (`places` remembers them):
 * a running agent touches its card on every event, and sorting by that made working cards swap places. */
export function keepPlaces(cards: Card[], places: Map<string, number>): Card[] {
  for (const card of sortCards(cards)) if (!places.has(card.room)) places.set(card.room, places.size);
  return [...cards].sort((a, b) => ORDER[a.status] - ORDER[b.status] || places.get(a.room)! - places.get(b.room)!);
}

/** Whether the agent is at work and not held up: a knock waits beside a run, it does not stop it. */
export function isWorking(card: Card): boolean {
  return card.status === "running" || (card.status === "join" && card.doing !== null);
}

/** The sessions at work, and those on this computer that someone else is connected to. */
export function activeSessions(list: Card[]): { card: Card; guests: Participant[] }[] {
  return list.flatMap((card) => {
    // An offline card still holds who was there when it was last heard from.
    if (card.status === "offline") return [];
    const guests = card.kind === "hosted" ? card.people.filter((person) => person.connected && person.role !== "host") : [];
    return isWorking(card) || guests.length > 0 ? [{ card, guests }] : [];
  });
}

/** Things that wait for this person: approvals to answer, the agent's questions and knocks. */
export function waitingCount(list: Card[]): number {
  return list.reduce((sum, card) => sum + card.approvals.length + card.questions.length + card.joins.length, 0);
}
