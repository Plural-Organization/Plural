// An organization's chat as this page knows it (ADR 0026): profiles, the channels' messages and
// topics, who is typing. One long-polled event stream keeps it live; a chat is loaded when opened.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ChatMessage, ChosenPresence, HubEventPage, NewMessage, OrgProfileChange, Profile, ProfileChange, RoomEntryRequest, Topic, Conversation, ConnectorConsent } from "@plural/client";
import { hub } from "./hub";

/** A chat is a channel's own (`channel`) or a topic's (`t:topic`). */
export const threadOf = (channel: string, topic: string | null): string => (topic === null ? channel : `t:${topic}`);
const threadOfMessage = (message: ChatMessage): string => threadOf(message.channel_id, message.topic_id ?? null);

export interface Thread {
  items: ChatMessage[];
  /** Where the older page ends; null once the start is reached. */
  before: string | null;
  loading: boolean;
}

export interface ChatSnapshot {
  me: Profile | null;
  profiles: Record<string, Profile>;
  threads: Record<string, Thread>;
  /** The topics of each channel whose list was opened, most recently active first. */
  topics: Record<string, Topic[]>;
  /** Who types where, until when (this computer's clock). */
  typing: Record<string, Record<string, number>>;
  /** Chats with messages this person has not seen. */
  unread: Record<string, true>;
  /** Counts the context changes seen in the stream, so an open context page asks again. */
  contextAt: number;
  /** Counts changed tasks, so an open list of them asks again (ADR 0057). */
  tasksAt: number;
  /** Changes when a file of a channel, or where one is used, may have. */
  filesAt: number;
  /** Changes only with a file itself: a version, a note, or it is gone. */
  versionsAt: number;
  /** Counts inbox events, so the inbox is asked again at once. */
  inboxAt: number;
  /** Asks into private rooms not answered yet: into this person's rooms, and their own. */
  entries: RoomEntryRequest[];
  /** Rooms asking to use this person's own connectors, not yet answered (ADR 0030). */
  consents: ConnectorConsent[];
  /** This person's direct messages, the latest first. */
  conversations: Conversation[];
  /** Chats whose last page did not load; asked again while on screen. */
  failed: Record<string, boolean>;
  live: boolean;
  error: Error | null;
}

/** A message for this person: it mentions them, or came in one of their direct messages. */
export interface Ping {
  message: ChatMessage;
  direct: boolean;
}

const EMPTY: ChatSnapshot = { me: null, profiles: {}, threads: {}, topics: {}, typing: {}, unread: {}, contextAt: 0, tasksAt: 0, filesAt: 0, versionsAt: 0, inboxAt: 0, entries: [], consents: [], conversations: [], failed: {}, live: false, error: null };
const TYPING_MS = 8_000;
const TYPING_EVERY_MS = 4_000;
const RETRY_MS = 3_000;

const once = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** A new message goes where its time puts it: after a break two may arrive the other way round, and everybody reads one order. */
export function upsert(items: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const at = items.findIndex((item) => item.id === message.id);
  if (at !== -1) return items.map((item, index) => (index === at ? message : item));
  const sent = Date.parse(message.created_at);
  let place = items.length;
  while (place > 0 && Date.parse(items[place - 1]!.created_at) > sent) place -= 1;
  return [...items.slice(0, place), message, ...items.slice(place)];
}

function topicFirst(topics: Topic[], topic: Topic): Topic[] {
  const rest = topics.filter((item) => item.id !== topic.id);
  const when = (item: Topic) => item.last_message_at ?? item.created_at;
  return [...rest, topic].sort((a, b) => when(b).localeCompare(when(a)));
}

function latestFirst(conversations: Conversation[], conversation: Conversation): Conversation[] {
  const when = (item: Conversation) => item.last_message_at ?? item.created_at;
  return [...conversations.filter((item) => item.id !== conversation.id), conversation].sort((a, b) => when(b).localeCompare(when(a)));
}

// Who was last seen in each organization, for the page's life: coming back to one, or to another,
// shows its people (and this person, whose profile is the same everywhere) at once, not after a load.
type Known = Pick<ChatSnapshot, "me" | "profiles" | "conversations">;
const known = new Map<string, Known>();
let lastMe: Profile | null = null;

export class OrgChat {
  private state: ChatSnapshot;
  private listeners = new Set<() => void>();
  private alive = false;
  private cursor: string | null = null;
  private typedAt = 0;
  /** The people are to be asked for, for the first time or again. */
  private peopleDue = false;
  /** The chat on screen: its messages are seen as they come. */
  private looking = new Set<string>();
  /** Told of each message for this person that is not on screen, or is while the window is hidden. */
  onPing: ((ping: Ping) => void) | null = null;

  constructor(
    readonly organization: string,
    private readonly onRoster: () => void,
  ) {
    const seen = known.get(organization);
    this.state = { ...EMPTY, ...seen, me: seen?.me ?? lastMe };
  }

  /** Whether the people and direct messages are known, not only what was kept from before. */
  get peopleLoaded(): boolean {
    return this.cursor !== null && !this.peopleDue;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): ChatSnapshot => this.state;

  private set(change: Partial<ChatSnapshot>): void {
    this.state = { ...this.state, ...change };
    const { me, profiles, conversations } = this.state;
    known.set(this.organization, { me, profiles, conversations });
    if (me !== null) lastMe = me;
    this.listeners.forEach((listener) => listener());
  }

  start(): void {
    if (this.alive) return;
    this.alive = true;
    void this.follow();
  }

  stop(): void {
    this.alive = false;
  }

  private async loadPeople(): Promise<void> {
    const api = hub();
    const [me, people, entries, conversations, consents] = await Promise.all([api.profile(), api.profiles(this.organization), api.roomRequestsIn(this.organization), api.conversations(this.organization), api.connectorConsents(this.organization)]);
    this.set({ me: people.find((item) => item.account_id === me.account_id) ?? me, profiles: Object.fromEntries(people.map((item) => [item.account_id, item])), entries: [...entries.items], conversations: [...conversations.items], consents: consents.items.filter((item) => item.status === "pending") });
  }

  private async follow(): Promise<void> {
    const api = hub();
    while (this.alive) {
      try {
        if (this.cursor === null) {
          this.cursor = (await api.events(this.organization)).cursor;
          this.peopleDue = true;
          this.set({ live: true, error: null });
        }
        // Messages come all the same while the people did not load; they are asked for again soon.
        if (this.peopleDue) await this.loadPeople().then(() => (this.peopleDue = false), (error: unknown) => console.warn("people not loaded", error));
        const page: HubEventPage = await api.events(this.organization, this.cursor, this.peopleDue ? RETRY_MS / 1000 : 25);
        if (!this.alive) return;
        if (page.reset) {
          this.cursor = page.cursor;
          await this.reload();
          continue;
        }
        this.apply(page);
        this.cursor = page.cursor;
        if (!this.state.live) this.set({ live: true, error: null });
        for (const key of this.looking) if (this.state.threads[key] === undefined) void this.open(key);
      } catch (error) {
        if (!this.alive) return;
        this.set({ live: false, error: error instanceof Error ? error : new Error(String(error)) });
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /** After falling too far behind: everything open is asked again. */
  private async reload(): Promise<void> {
    this.peopleDue = true;
    const threads = Object.keys(this.state.threads);
    this.set({ threads: {}, tasksAt: this.state.tasksAt + 1, filesAt: this.state.filesAt + 1, versionsAt: this.state.versionsAt + 1 });
    await Promise.all(threads.map((key) => this.open(key)));
    await Promise.all(Object.keys(this.state.topics).map((channel) => this.loadTopics(channel).catch(() => undefined)));
    this.onRoster();
  }

  private apply(page: HubEventPage): void {
    let { threads, topics, typing, profiles, me, unread, contextAt, tasksAt, filesAt, versionsAt, inboxAt, entries, conversations, consents } = this.state;
    let roster = false;
    const pings: Ping[] = [];
    for (const event of page.items) {
      if (event.kind === "message") {
        const key = threadOfMessage(event.message);
        const thread = threads[key];
        if (thread !== undefined) threads = { ...threads, [key]: { ...thread, items: upsert(thread.items, event.message) } };
        const fresh = event.message.edited_at == null && event.message.deleted_at == null && thread?.items.every((item) => item.id !== event.message.id) !== false;
        if (fresh && event.message.author_account_id !== me?.account_id && !this.looking.has(key)) unread = { ...unread, [key]: true };
        if (fresh && me !== null && event.message.author_account_id !== me.account_id) {
          const direct = conversations.some((item) => item.id === event.message.channel_id);
          const mentioned = (event.message.mentions ?? []).includes(me.account_id);
          const hidden = typeof document !== "undefined" && document.hidden;
          if ((direct || mentioned) && (hidden || !this.looking.has(key))) pings.push({ message: event.message, direct });
        }
        if ((event.message.attachments?.length ?? 0) > 0 || event.message.deleted_at != null) filesAt += 1;
        // A message ends its author's typing.
        const typers = typing[key];
        if (typers?.[event.message.author_account_id] !== undefined) {
          const { [event.message.author_account_id]: _, ...rest } = typers;
          typing = { ...typing, [key]: rest };
        }
      } else if (event.kind === "topic") {
        const list = topics[event.topic.channel_id];
        if (list !== undefined) topics = { ...topics, [event.topic.channel_id]: topicFirst(list, event.topic) };
      } else if (event.kind === "typing") {
        if (event.account_id === me?.account_id) continue;
        const key = threadOf(event.channel_id, event.topic_id ?? null);
        typing = { ...typing, [key]: { ...typing[key], [event.account_id]: Date.now() + TYPING_MS } };
      } else if (event.kind === "profile") {
        profiles = { ...profiles, [event.profile.account_id]: event.profile };
        // The stream shows this person as others see them; their own choice (invisible) stays.
        if (event.profile.account_id === me?.account_id) me = { ...event.profile, presence: me.presence };
      } else if (event.kind === "context") {
        contextAt += 1;
        filesAt += 1;
      } else if (event.kind === "inbox") {
        inboxAt += 1;
      } else if (event.kind === "connector_consent") {
        const rest = consents.filter((item) => item.id !== event.consent.id);
        consents = event.consent.status === "pending" ? [...rest, event.consent] : rest;
      } else if (event.kind === "conversation") {
        conversations = latestFirst(conversations, event.conversation);
      } else if (event.kind === "room_request") {
        const rest = entries.filter((item) => item.id !== event.request.id);
        entries = event.request.status === "pending" ? [...rest, event.request] : rest;
        // What the reader may do with the room changed.
        roster = true;
      } else if (event.kind === "removed") {
        if (event.what === "file") {
          filesAt += 1;
          versionsAt += 1;
        } else if (event.what === "context") {
          contextAt += 1;
          filesAt += 1;
        }
        else {
          const channel = event.channel_id ?? "";
          const list = topics[channel];
          if (list !== undefined) topics = { ...topics, [channel]: list.filter((topic) => topic.id !== event.id) };
          const { [threadOf(channel, event.id)]: _, ...rest } = threads;
          threads = rest;
        }
      } else if (event.kind === "task") {
        tasksAt += 1;
        filesAt += 1;
      } else if (event.kind === "file") {
        filesAt += 1;
        versionsAt += 1;
      } else {
        roster = true;
      }
    }
    this.set({ threads, topics, typing, profiles, me, unread, contextAt, tasksAt, filesAt, versionsAt, inboxAt, entries, conversations, consents });
    if (this.onPing !== null) for (const ping of pings) this.onPing(ping);
    if (roster) this.onRoster();
  }

  /** A conversation just started here shows at once, before the stream says so. */
  started(conversation: Conversation): void {
    this.set({ conversations: latestFirst(this.state.conversations, conversation) });
  }

  /** Loads a chat's newest page, once. */
  async open(key: string): Promise<void> {
    if (this.state.threads[key] !== undefined) return;
    this.set({ threads: { ...this.state.threads, [key]: { items: [], before: null, loading: true } }, failed: { ...this.state.failed, [key]: false } });
    try {
      const page = key.startsWith("t:") ? await hub().topicMessages(key.slice(2)) : await hub().messages(key);
      const thread: Thread | undefined = this.snapshot().threads[key];
      // Messages that came by the stream meanwhile are kept.
      const items = (thread?.items ?? []).reduce((all, message) => upsert(all, message), [...page.items]);
      this.set({ threads: { ...this.state.threads, [key]: { items, before: page.before ?? null, loading: false } } });
    } catch (error) {
      const { [key]: _, ...rest } = this.state.threads;
      this.set({ threads: rest, failed: { ...this.state.failed, [key]: true }, error: error instanceof Error ? error : new Error(String(error)) });
    }
  }

  async older(key: string): Promise<void> {
    const thread = this.state.threads[key];
    if (thread === undefined || thread.before === null || thread.loading) return;
    this.set({ threads: { ...this.state.threads, [key]: { ...thread, loading: true } }, failed: { ...this.state.failed, [key]: false } });
    let page;
    try {
      page = key.startsWith("t:") ? await hub().topicMessages(key.slice(2), thread.before) : await hub().messages(key, thread.before);
    } catch (error) {
      const left = this.state.threads[key];
      if (left !== undefined) this.set({ threads: { ...this.state.threads, [key]: { ...left, loading: false } }, failed: { ...this.state.failed, [key]: true }, error: error instanceof Error ? error : new Error(String(error)) });
      return;
    }
    const now = this.state.threads[key] ?? thread;
    const known = new Set(now.items.map((item) => item.id));
    this.set({ threads: { ...this.state.threads, [key]: { items: [...page.items.filter((item) => !known.has(item.id)), ...now.items], before: page.before ?? null, loading: false } } });
  }

  /** The chat on screen, whose messages count as seen. */
  look(key: string | null, on: boolean): void {
    if (key === null) return;
    if (on) {
      this.looking.add(key);
      if (this.state.unread[key]) {
        const { [key]: _, ...rest } = this.state.unread;
        this.set({ unread: rest });
      }
    } else this.looking.delete(key);
  }

  async loadTopics(channel: string): Promise<void> {
    const list = await hub().topics(channel);
    this.set({ topics: { ...this.state.topics, [channel]: list } });
  }

  private landed(message: ChatMessage): void {
    const key = threadOfMessage(message);
    const thread = this.state.threads[key];
    if (thread !== undefined) this.set({ threads: { ...this.state.threads, [key]: { ...thread, items: upsert(thread.items, message) } } });
  }

  private unanswered: { same: string; key: string } | null = null;

  async send(channel: string, topic: string | null, message: NewMessage): Promise<void> {
    this.typedAt = 0;
    // Without an answer the message may still have reached the hub: sent again, it keeps its key and is not said twice.
    const same = JSON.stringify([channel, topic, message]);
    const key = this.unanswered?.same === same ? this.unanswered.key : once();
    this.unanswered = null;
    let made: ChatMessage;
    try {
      made = topic === null ? await hub().send(channel, message, key) : await hub().sendInTopic(topic, message, key);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status ?? 0;
      if (status < 400 || status >= 500) this.unanswered = { same, key };
      throw error;
    }
    this.landed(made);
  }

  async edit(message: string, body: string): Promise<void> {
    this.landed(await hub().editMessage(message, body));
  }

  async remove(message: ChatMessage): Promise<void> {
    await hub().deleteMessage(message.id);
    this.landed({ ...message, body: "", reactions: [], deleted_at: new Date().toISOString() });
  }

  async react(message: string, emoji: string, on: boolean): Promise<void> {
    this.landed(await hub().react(message, emoji, on));
  }

  async startTopic(channel: string, title: string, from: string | null, body: string | null): Promise<Topic> {
    const topic = await hub().createTopic(channel, { title, fromMessage: from, body }, once());
    const list = this.state.topics[channel] ?? [];
    this.set({ topics: { ...this.state.topics, [channel]: topicFirst(list, topic) } });
    return topic;
  }

  async archiveTopic(topic: Topic, archived: boolean): Promise<void> {
    const changed = await hub().updateTopic(topic.id, { archived });
    const list = this.state.topics[topic.channel_id] ?? [];
    this.set({ topics: { ...this.state.topics, [topic.channel_id]: topicFirst(list, changed) } });
  }

  /** Deletes a topic for good; its chat closes here at once, for others when the event comes. */
  async deleteTopic(topic: Topic): Promise<void> {
    await hub().deleteTopic(topic.id);
    const list = this.state.topics[topic.channel_id] ?? [];
    const { [threadOf(topic.channel_id, topic.id)]: _, ...threads } = this.state.threads;
    this.set({ topics: { ...this.state.topics, [topic.channel_id]: list.filter((item) => item.id !== topic.id) }, threads });
  }

  /** Says this person types, at most every few seconds. */
  typed(channel: string, topic: string | null): void {
    const now = Date.now();
    if (now - this.typedAt < TYPING_EVERY_MS) return;
    this.typedAt = now;
    void hub().typing(channel, topic).catch(() => undefined);
  }

  async setPresence(presence: ChosenPresence): Promise<void> {
    this.set({ me: await hub().setPresence(presence) });
  }

  async updateProfile(change: ProfileChange): Promise<void> {
    const me = await hub().updateProfile(change);
    this.set({ me, profiles: { ...this.state.profiles, [me.account_id]: { ...me, presence: this.state.profiles[me.account_id]?.presence ?? me.presence } } });
  }

  async updateOrgProfile(change: OrgProfileChange): Promise<void> {
    await hub().updateOrgProfile(this.organization, change);
    this.onRoster();
  }
}

/** The chat of `organization`, live while it is shown. It does not render for what it says: read it with `useChat`. */
export function useOrgChat(organization: string | null, onRoster: () => void): OrgChat | null {
  // `onRoster` is a fresh function each render; the chat keeps the first one, which refreshes the same organization.
  const chat = useMemo(() => (organization === null ? null : new OrgChat(organization, onRoster)), [organization]);
  useEffect(() => {
    if (chat === null) return;
    chat.start();
    return () => chat.stop();
  }, [chat]);
  return chat;
}

/**
 * One part of the chat. The parts keep their identity until an event changes them, so a view
 * renders for what it shows and not for each message, typing mark or profile in the stream.
 */
export function useChat<T>(chat: OrgChat | null, pick: (state: ChatSnapshot) => T): T {
  return useSyncExternalStore(chat?.subscribe ?? noop, () => pick(chat === null ? EMPTY : chat.snapshot()));
}

const noop = () => () => undefined;

/** The names of who types in `key` now. */
export function typers(state: ChatSnapshot, key: string, now: number): string[] {
  return Object.entries(state.typing[key] ?? {})
    .filter(([, until]) => until > now)
    .map(([account]) => account);
}
