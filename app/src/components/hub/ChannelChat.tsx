// A channel's chat, its topics and its people (ADR 0026). The channel's own chat fills the middle; an
// open topic sits beside it, and the people of the organization down the right edge, by status.
import { Popover } from "@base-ui/react/popover";
import { ListSkeleton } from "../ui/skeleton";
import { LayoutGridIcon, SquareTerminalIcon, ArchiveIcon, ArchiveRestoreIcon, BookOpenIcon, MonitorIcon, PlugIcon, UserIcon, BookPlusIcon, CornerUpLeftIcon, MicIcon, PaperclipIcon, EllipsisIcon, HashIcon, LockIcon, MessagesSquareIcon, PencilIcon, PlusIcon, SendHorizontalIcon, SmileIcon, SmilePlusIcon, Trash2Icon, UsersIcon, XIcon } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PLURAL_ACCOUNT, type ChatMessage, type Ground, type HubChannel, type OrgMember, type Profile, type SharedRoom, type TeamTask, type Topic } from "@plural/client";
import { lang, t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason, shell } from "~/platform";
import { roomActivity } from "../chat/work";
import { MAX_VOICE_MS, prepare, record, type Pending, type Recording } from "~/state/attachments";
import { changeDraft, forgetProblems, sendDraft, useChatDraft } from "~/state/chatDrafts";
import { threadOf, typers, useChat, type ChatSnapshot, type OrgChat } from "~/state/chat";
import { hub } from "~/state/hub";
import { Attachments, PendingTray, RecordingBar } from "./Attachments";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { ConfirmDelete } from "../ConfirmDelete";
import { BackButton } from "../PhoneBack";
import { handheld, usePhone, usePhoneBack } from "~/lib/device";
import { ToEnd, useFollowEnd } from "../chat/FollowEnd";
import { Mentioned } from "../chat/Mentioned";
import { chatParts } from "~/lib/chatText";
import { stickerCode, stickerOf, wordsOf } from "~/lib/stickers";
import { EmojiPicker, QUICK } from "./EmojiPicker";
import { Sticker } from "./Sticker";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { nameOf, PersonAvatar, PersonPopover } from "./people";
import { roomState } from "~/lib/roomState";
import { useMission } from "~/state/mission";
import { useVisits } from "~/state/roomVisits";
import { useFileList } from "~/state/files";
import { useTaskList } from "~/state/tasks";
import { TaskReading } from "./tasks/TaskReading";
import { FilesTab, type FilesHost } from "./files/FilesTab";
import { FileLinkButton } from "./files/parts";
import { FreeWork } from "./tasks/FreeWork";
import { TasksTab, type TaskHost } from "./tasks/TasksTab";
import { handedTo, waitingHandoff } from "~/lib/tasks";
import { Segmented } from "../ui/segmented";

// Messages of one author closer than this read as one group.
const GROUP_MS = 7 * 60_000;

export interface ChatPeople {
  me: string;
  members: readonly OrgMember[];
  profiles: Record<string, Profile>;
  manages: boolean;
  onEditProfile: () => void;
  /** @Plural answers here: only then is it offered to mention. */
  plural?: boolean;
}

const messages = (count: number) => (count === 1 ? t("1 message") : t("{count} messages", { count }));

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

function when(iso: string): string {
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat(lang(), { hour: "2-digit", minute: "2-digit" }).format(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (sameDay(at, today)) return t("Today at {time}", { time });
  if (sameDay(at, yesterday)) return t("Yesterday at {time}", { time });
  return `${new Intl.DateTimeFormat(lang(), { day: "numeric", month: "short", year: "numeric" }).format(at)} ${time}`;
}

const clock = (iso: string) => new Intl.DateTimeFormat(lang(), { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const day = (iso: string) => new Intl.DateTimeFormat(lang(), { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));

/** The text with each `@name` of a member marked, the ones naming this person brighter. */
/** Who a message can mention: the people here, and Plural (ADR 0033). */
type Mentionable = Pick<OrgMember, "account_id" | "name">;
const PLURAL: Mentionable = { account_id: PLURAL_ACCOUNT, name: "Plural" };
const NO_QUERY = {};
// A channel this quiet still offers its first moves at its start.
const QUIET = 10;

const mentionable = (people: ChatPeople): Mentionable[] => (people.plural ? [PLURAL, ...people.members] : [...people.members]);

/** What one of Plural's answers rests on, under it. */
function Grounds({ items }: { items: readonly Ground[] }) {
  const icon = { message: MessagesSquareIcon, context: BookOpenIcon, connector: PlugIcon, room: MonitorIcon, person: UserIcon } as const;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      <span className="text-2xs text-muted-foreground">{t("Based on")}</span>
      {items.map((ground, index) => {
        const Icon = icon[ground.kind];
        const jump = ground.kind === "message" && ground.id ? () => document.querySelector(`[data-message="${ground.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }) : undefined;
        return (
          <button key={index} type="button" disabled={jump === undefined} onClick={jump} title={ground.label} className="flex max-w-56 items-center gap-1 rounded-md border bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground enabled:hover:bg-muted enabled:hover:text-foreground">
            <Icon className="size-3 shrink-0" />
            <span className="truncate">{ground.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Body({ text, people, mentions }: { text: string; people: ChatPeople; mentions: readonly string[] }) {
  // @Plural is marked where the message reached it, whether or not it answers now; typed while it was off, it is text.
  const marked = mentions.includes(PLURAL_ACCOUNT) ? [PLURAL, ...people.members] : people.members;
  // A name of several words is marked whole, the same way as in rooms.
  const names = marked.map((member) => ({ name: member.name, me: member.account_id === people.me }));
  const plain = (part: string, key: number) => <Mentioned key={key} text={part} names={names} />;
  return (
    <>
      {chatParts(text).map((part, key) => {
        switch (part.kind) {
          case "text":
            return plain(part.text, key);
          case "code":
            return <code key={key} className="rounded-md border bg-muted/60 px-1 py-px font-mono text-[0.86em]">{part.text}</code>;
          case "block":
            return <pre key={key} className="my-1 overflow-x-auto rounded-lg border bg-muted/50 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre">{part.text}</pre>;
          case "bold":
            return <strong key={key} className="font-semibold">{plain(part.text, 0)}</strong>;
          case "italic":
            return <em key={key}>{plain(part.text, 0)}</em>;
          case "strike":
            return <s key={key} className="text-muted-foreground">{plain(part.text, 0)}</s>;
          case "file":
            return <FileLinkButton key={key} id={part.id} name={part.text} />;
          case "link":
            // Only http and https reach here; it opens in the browser, never inside the app.
            return <a key={key} href={part.href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2 hover:no-underline">{part.text}</a>;
        }
      })}
    </>
  );
}

/** Who put a reaction, by name, with the person reading first when they did. */
function reactors(accounts: readonly string[], people: ChatPeople): string[] {
  const mine = accounts.includes(people.me);
  const others = accounts.filter((account) => account !== people.me).map((account) => nameOf(account, people.members, people.profiles));
  return mine ? [t("You"), ...others] : others;
}

interface Actions {
  onReply: (message: ChatMessage) => void;
  onTopic: ((message: ChatMessage) => void) | null;
  onOpenTopic: (topic: string) => void;
  onEdit: (message: ChatMessage, body: string) => Promise<void>;
  onDelete: (message: ChatMessage) => void;
  onReact: (message: ChatMessage, emoji: string, on: boolean) => void;
  /** Turns the message into a page of the channel's context; null where nothing can be added. */
  onContext: ((message: ChatMessage) => void) | null;
}

function Editor({ initial, onSave, onCancel }: { initial: string; onSave: (body: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const body = text.trim();
    if (body === "" || busy) return;
    if (body === initial) return onCancel();
    setBusy(true);
    try {
      await onSave(body);
      onCancel();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1">
      <textarea
        autoFocus
        rows={Math.min(8, text.split("\n").length)}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") onCancel();
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void save();
          }
        }}
        className="w-full resize-none rounded-lg border bg-muted/40 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p className="mt-1 text-2xs text-muted-foreground">{t("Escape to cancel · Enter to save")}</p>
    </div>
  );
}

function Row({ message, previous, people, byId, topicOf, actions }: { message: ChatMessage; previous: ChatMessage | undefined; people: ChatPeople; byId: Map<string, ChatMessage>; topicOf: (id: string) => Topic | undefined; actions: Actions }) {
  const [editing, setEditing] = useState(false);
  const mine = message.author_account_id === people.me;
  const gone = message.deleted_at != null;
  const sticker = gone ? null : stickerOf(message.body);
  const replied = message.reply_to ? byId.get(message.reply_to) : undefined;
  const grouped = previous !== undefined && !message.reply_to && previous.author_account_id === message.author_account_id && previous.deleted_at == null && new Date(message.created_at).getTime() - new Date(previous.created_at).getTime() < GROUP_MS && sameDay(new Date(previous.created_at), new Date(message.created_at));
  const author = nameOf(message.author_account_id, people.members, people.profiles);
  const profile = people.profiles[message.author_account_id];
  const member = people.members.find((item) => item.account_id === message.author_account_id);
  const mentionsMe = message.mentions?.includes(people.me) ?? false;
  const topic = message.thread_id ? topicOf(message.thread_id) : undefined;
  const card = { profile, member, account: message.author_account_id, mine, onEdit: people.onEditProfile };
  return (
    <div data-message={message.id} tabIndex={-1} className={cn("group/msg relative px-4 py-0.5 outline-none hover:bg-muted/40 pointer-coarse:focus-within:bg-muted/40", !grouped && "mt-3", mentionsMe && "border-s-2 border-warning bg-warning/8 hover:bg-warning/12")}>
      {replied !== undefined ? (
        <div className="ms-[3.25rem] mb-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground before:absolute before:start-[1.95rem] before:top-2.5 before:h-2 before:w-6 before:rounded-tl-md before:border-s-2 before:border-t-2 before:border-muted-foreground/40">
          <PersonAvatar profile={people.profiles[replied.author_account_id]} account={replied.author_account_id} name={nameOf(replied.author_account_id, people.members, people.profiles)} size={16} />
          <span className="shrink-0 font-medium text-foreground/80">{nameOf(replied.author_account_id, people.members, people.profiles)}</span>
          <span className="truncate">{replied.deleted_at ? t("Message deleted") : wordsOf(replied.body) || (replied.attachments.some((item) => item.kind === "audio") ? t("Voice message") : t("Attachment"))}</span>
        </div>
      ) : null}
      <div className="chat-row flex gap-3">
        <div className="w-10 shrink-0">
          {grouped ? (
            <span className="block pt-1 text-end text-2xs text-muted-foreground opacity-0 group-hover/msg:opacity-100">{clock(message.created_at)}</span>
          ) : (
            <PersonPopover
              {...card}
              trigger={
                <button type="button" className="mt-0.5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={author}>
                  <PersonAvatar profile={profile} account={message.author_account_id} name={author} size={40} />
                </button>
              }
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          {!grouped ? (
            <div className="flex items-baseline gap-2">
              <PersonPopover trigger={<button type="button" className="truncate text-sm font-semibold hover:underline">{author}</button>} {...card} />
              <span className="text-2xs text-muted-foreground">{when(message.created_at)}</span>
            </div>
          ) : null}
          {editing ? (
            <Editor initial={message.body} onSave={(body) => actions.onEdit(message, body)} onCancel={() => setEditing(false)} />
          ) : gone ? (
            <p className="text-sm text-muted-foreground italic">{t("Message deleted")}</p>
          ) : (
            <>
              {sticker ? (
                <Sticker sticker={sticker} height={84} className="my-1" />
              ) : message.body ? (
                <div className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                  <Body text={message.body} people={people} mentions={message.mentions ?? []} />
                  {message.edited_at ? <span className="ms-1 text-2xs text-muted-foreground" title={when(message.edited_at)}>({t("edited")})</span> : null}
                </div>
              ) : null}
              {message.attachments.length > 0 ? <Attachments items={message.attachments} /> : null}
              {message.grounds && message.grounds.length > 0 ? <Grounds items={message.grounds} /> : null}
            </>
          )}
          {message.reactions.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {message.reactions.map((reaction) => {
                const on = reaction.accounts.includes(people.me);
                const who = reactors(reaction.accounts, people);
                return (
                  <Tooltip key={reaction.emoji}>
                    <TooltipTrigger
                      delay={120}
                      render={
                        <button
                          type="button"
                          aria-label={t("{emoji}: {names}", { emoji: reaction.emoji, names: who.join(", ") })}
                          onClick={() => actions.onReact(message, reaction.emoji, !on)}
                          className={cn("flex h-6 items-center gap-1 rounded-md border px-1.5 text-xs tabular-nums transition-colors", on ? "border-primary/60 bg-primary/15 text-primary" : "border-transparent bg-muted/70 hover:border-border")}
                        >
                          <span>{reaction.emoji}</span>
                          {reaction.accounts.length}
                        </button>
                      }
                    />
                    {/* Who reacted: the people by name, one to a line, under the emoji they chose. */}
                    <TooltipPopup side="top" className="max-w-56">
                      <span className="flex flex-col gap-0.5 py-0.5 text-start">
                        <span className="text-xl leading-none">{reaction.emoji}</span>
                        {who.slice(0, 12).map((name, at) => (
                          <span key={at} className="truncate text-xs">{name}</span>
                        ))}
                        {who.length > 12 ? <span className="text-xs text-muted-foreground">{t("and {count} more", { count: who.length - 12 })}</span> : null}
                      </span>
                    </TooltipPopup>
                  </Tooltip>
                );
              })}
              <EmojiPicker onPick={(emoji) => actions.onReact(message, emoji, true)}>
                <button type="button" aria-label={t("Add a reaction")} className="flex h-6 items-center rounded-md bg-muted/70 px-1.5 text-muted-foreground opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 hover:text-foreground">
                  <SmilePlusIcon className="size-3.5" />
                </button>
              </EmojiPicker>
            </div>
          ) : null}
          {message.thread_id ? (
            <button type="button" onClick={() => actions.onOpenTopic(message.thread_id!)} className="mt-1 flex max-w-md items-center gap-2 rounded-lg border bg-muted/30 px-2.5 py-1.5 text-start text-xs hover:bg-muted/60">
              <MessagesSquareIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-semibold">{topic?.title ?? t("Topic")}</span>
              {topic ? <span className="shrink-0 text-primary">{messages(topic.message_count)}</span> : null}
            </button>
          ) : null}
        </div>
      </div>
      {!gone && !editing ? (
        <div className="absolute end-4 -top-3 z-10 hidden items-center rounded-lg border bg-popover p-0.5 shadow-sm group-hover/msg:flex has-data-popup-open:flex pointer-coarse:group-focus-within/msg:flex phone:-top-8 phone:p-1">
          {QUICK.slice(0, 3).map((emoji) => (
            <button key={emoji} type="button" title={emoji} onClick={() => actions.onReact(message, emoji, !(message.reactions.find((item) => item.emoji === emoji)?.accounts.includes(people.me) ?? false))} className="flex size-7 items-center justify-center phone:size-9 phone:text-lg rounded-md text-sm hover:bg-accent">
              {emoji}
            </button>
          ))}
          <EmojiPicker onPick={(emoji) => actions.onReact(message, emoji, true)}>
            <Button size="icon-xs" variant="ghost" title={t("Add a reaction")} aria-label={t("Add a reaction")}>
              <SmilePlusIcon />
            </Button>
          </EmojiPicker>
          <Button size="icon-xs" variant="ghost" title={t("Reply")} aria-label={t("Reply")} onClick={() => actions.onReply(message)}>
            <CornerUpLeftIcon />
          </Button>
          {actions.onContext ? (
            <Button size="icon-xs" variant="ghost" title={t("Save as a page")} aria-label={t("Save as a page")} onClick={() => actions.onContext!(message)}>
              <BookPlusIcon />
            </Button>
          ) : null}
          {actions.onTopic && !message.thread_id ? (
            <Button size="icon-xs" variant="ghost" title={t("Start a topic")} aria-label={t("Start a topic")} onClick={() => actions.onTopic!(message)}>
              <MessagesSquareIcon />
            </Button>
          ) : null}
          {mine || people.manages ? (
            <Menu>
              <MenuTrigger render={<Button size="icon-xs" variant="ghost" />} aria-label={t("More")}>
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end" className="min-w-44">
                {mine ? (
                  <MenuItem disabled={!message.body || sticker !== null} onClick={() => setEditing(true)}>
                    <PencilIcon /> {t("Edit message")}
                  </MenuItem>
                ) : null}
                <MenuItem onClick={() => actions.onReply(message)}>
                  <CornerUpLeftIcon /> {t("Reply")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => actions.onDelete(message)}>
                  <Trash2Icon /> {t("Delete message")}
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Messages({ chat, state, thread, people, topicOf, actions, intro }: { chat: OrgChat; state: ChatSnapshot; thread: string; people: ChatPeople; topicOf: (id: string) => Topic | undefined; actions: Actions; intro: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  const loaded = state.threads[thread];
  const items = loaded?.items ?? [];
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const ownLast = useMemo(() => items.filter((item) => item.author_account_id === people.me).at(-1)?.id ?? null, [items, people.me]);
  const follow = useFollowEnd(box, items.at(-1)?.id ?? null, ownLast, thread);

  // An older page, read in above, keeps the place read; the end is followed by `follow`.
  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return;
    if (!follow.pinned.current && el.scrollHeight > height.current && el.scrollTop < 40) el.scrollTop += el.scrollHeight - height.current;
    height.current = el.scrollHeight;
  }, [items]);

  useEffect(() => {
    const el = top.current;
    if (el === null) return;
    const seen = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void chat.older(thread);
    }, { root: box.current });
    seen.observe(el);
    return () => seen.disconnect();
  }, [chat, thread]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div ref={box} onScroll={follow.onScroll} className="min-h-0 flex-1 overflow-y-auto pb-4">
      <div>
      <div ref={top} />
      {state.failed[thread] ? (
        <div role="alert" className="flex items-center justify-center gap-2 px-4 py-3 text-xs text-muted-foreground">
          {t("Could not load")}
          <Button size="xs" variant="outline" onClick={() => void (loaded === undefined ? chat.open(thread) : chat.older(thread))}>
            {t("Try again")}
          </Button>
        </div>
      ) : loaded === undefined || (loaded.loading && items.length === 0) ? (
        <ListSkeleton rows={5} avatar className="px-3 pt-4" />
      ) : null}
      {loaded !== undefined && loaded.before === null && !loaded.loading ? intro : null}
      {loaded?.loading && items.length > 0 ? (
        <div className="flex justify-center py-2">
          <Spinner size="sm" />
        </div>
      ) : null}
      {items.map((message, index) => {
        const previous = items[index - 1];
        const newDay = previous === undefined || !sameDay(new Date(previous.created_at), new Date(message.created_at));
        return (
          <Fragment key={message.id}>
            {newDay ? (
              <div className="mx-4 mt-5 mb-1 flex items-center gap-2 text-2xs font-semibold text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                {day(message.created_at)}
                <span className="h-px flex-1 bg-border" />
              </div>
            ) : null}
            <Row message={message} previous={newDay ? undefined : previous} people={people} byId={byId} topicOf={topicOf} actions={actions} />
          </Fragment>
        );
      })}
      </div>
    </div>
    <ToEnd follow={follow} />
    </div>
  );
}

function Typing({ names }: { names: string[] }) {
  const text = names.length === 0 ? "" : names.length === 1 ? t("{name} is typing…", { name: names[0]! }) : names.length === 2 ? t("{a} and {b} are typing…", { a: names[0]!, b: names[1]! }) : t("Several people are typing…");
  return (
    <p aria-live="polite" className="flex h-5 items-center gap-1.5 px-4 text-2xs text-muted-foreground">
      {text ? (
        <>
          <span className="flex gap-0.5">
            {[0, 1, 2].map((dot) => (
              <span key={dot} className="size-1 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: `${dot * 120}ms` }} />
            ))}
          </span>
          <span className="font-medium">{text}</span>
        </>
      ) : null}
    </p>
  );
}

const takenDrops = new WeakSet<File[]>();

function Composer({ thread, placeholder, people, replying, onCancelReply, onSend, onTyping, disabled, dropped }: { thread: string; placeholder: string; people: ChatPeople; replying: ChatMessage | null; onCancelReply: () => void; onSend: (body: string, mentions: string[], pending: Pending[]) => Promise<void>; onTyping: () => void; disabled?: string | null; dropped: File[] }) {
  const { text, pending, busy, problem } = useChatDraft(thread);
  const setText = (next: string) => changeDraft(thread, (draft) => ({ ...draft, text: next }));
  const setPending = (change: (now: Pending[]) => Pending[]) => changeDraft(thread, (draft) => ({ ...draft, pending: change(draft.pending) }));
  const setProblem = (next: string | null) => changeDraft(thread, (draft) => ({ ...draft, problem: next }));
  const [recording, setRecording] = useState<Recording | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(text.length);
  const field = useRef<HTMLTextAreaElement>(null);
  const asking = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  const suggestions = asking ? mentionable(people).filter((member) => member.name.toLowerCase().startsWith(asking[1]!.toLowerCase())).slice(0, 6) : [];
  const [chosen, setChosen] = useState(0);

  useEffect(() => {
    if (replying) field.current?.focus();
  }, [replying]);

  const add = async (files: Iterable<File>) => {
    for (const file of files) {
      try {
        const ready = await prepare(file);
        setPending((now) => (now.length >= 10 ? now : [...now, ready]));
      } catch (error) {
        setProblem(reason(error));
      }
    }
  };

  useEffect(() => {
    // Once: the composer comes back with the same drop when the chat is opened again.
    if (dropped.length > 0 && !takenDrops.has(dropped)) {
      takenDrops.add(dropped);
      void add(dropped);
    }
  }, [dropped]);

  // One recording at a time, only while this box is there; `begun` is true from the press, before the microphone answers.
  const here = useRef({ gone: false, begun: false });
  useEffect(() => {
    here.current.gone = false;
    return () => void (here.current.gone = true);
  }, []);
  useEffect(() => {
    if (recording === null) {
      here.current.begun = false;
      return;
    }
    // At its longest it waits in the tray to be sent.
    const longest = setTimeout(() => {
      setRecording(null);
      void recording.stop().then((voice) => setPending((now) => [...now, voice]), (error: unknown) => setProblem(reason(error)));
    }, MAX_VOICE_MS);
    return () => {
      clearTimeout(longest);
      if (here.current.gone) recording.cancel();
    };
  }, [recording]);
  const startRecording = async () => {
    if (here.current.begun) return;
    here.current.begun = true;
    setProblem(null);
    try {
      const started = await record();
      if (here.current.gone) started.cancel();
      else setRecording(started);
    } catch (error) {
      here.current.begun = false;
      setProblem(error instanceof DOMException && error.name === "NotAllowedError" ? t("Plural may not use the microphone. Allow it in System Settings.") : reason(error));
    }
  };

  const mention = (member: Mentionable) => {
    const start = caret - (asking?.[1]?.length ?? 0) - 1;
    const next = `${text.slice(0, start)}@${member.name} ${text.slice(caret)}`;
    setText(next);
    const at = start + member.name.length + 2;
    setCaret(at);
    requestAnimationFrame(() => field.current?.setSelectionRange(at, at));
  };

  /** Puts an emoji where the caret is, and the caret after it. */
  const insert = (emoji: string) => {
    const at = Math.min(caret, text.length);
    setText(`${text.slice(0, at)}${emoji}${text.slice(at)}`);
    const next = at + emoji.length;
    setCaret(next);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next, next);
    });
  };

  const send = async (extra: Pending[] = []) => {
    const body = text.trim();
    const files = [...pending, ...extra];
    if ((body === "" && files.length === 0) || busy) return;
    const mentions = mentionable(people).filter((member) => new RegExp(`@${member.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![^\\s@,.!?:;])`, "i").test(body)).map((member) => member.account_id);
    try {
      await sendDraft(thread, body, files, extra, () => onSend(body, mentions, files), reason);
    } finally {
      field.current?.focus();
    }
  };

  return (
    <div className="relative px-4">
      {suggestions.length > 0 ? (
        <div className="dropdown-glass absolute inset-x-4 bottom-full mb-2 overflow-hidden rounded-xl p-1 shadow-lg">
          <p className="px-2 py-1 text-2xs font-semibold text-muted-foreground uppercase">{t("Members")}</p>
          {suggestions.map((member, index) => (
            <button key={member.account_id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => mention(member)} className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm", index === chosen % suggestions.length ? "bg-accent" : "hover:bg-accent/60")}>
              <PersonAvatar profile={people.profiles[member.account_id]} account={member.account_id} name={member.name} size={20} />
              <span className="font-medium">{member.name}</span>
              <span className="truncate text-xs text-muted-foreground">{people.profiles[member.account_id]?.display_name}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="overflow-hidden rounded-xl border bg-muted/40 focus-within:ring-2 focus-within:ring-ring/40">
        <PendingTray items={pending} onRemove={(gone) => setPending((now) => now.filter((item) => item.key !== gone))} />
        {replying ? (
          <div className="flex items-center gap-2 border-b bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{t("Replying to {name}", { name: nameOf(replying.author_account_id, people.members, people.profiles) })}</span>
            <button type="button" aria-label={t("Cancel reply")} onClick={onCancelReply} className="rounded-full p-0.5 hover:bg-accent hover:text-foreground">
              <XIcon className="size-3.5" />
            </button>
          </div>
        ) : null}
        {recording !== null ? (
          <RecordingBar
            recording={recording}
            onCancel={() => {
              recording.cancel();
              setRecording(null);
            }}
            onDone={() => {
              setRecording(null);
              void recording.stop().then(
                (voice) => send([voice]),
                (error: unknown) => setProblem(reason(error)),
              );
            }}
          />
        ) : (
        <div className="flex items-end gap-2 px-3 py-2">
          <Button size="icon-sm" variant="ghost" className="-ms-1" aria-label={t("Attach files to the message")} title={t("Attach files")} disabled={Boolean(disabled)} onClick={() => picker.current?.click()}>
            <PaperclipIcon />
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              void add(files);
            }}
          />
          <textarea
            ref={field}
            rows={1}
            value={text}
            disabled={Boolean(disabled)}
            placeholder={disabled ?? placeholder}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setChosen(0);
              if (event.target.value.trim() !== "") onTyping();
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (files.length === 0) return;
              event.preventDefault();
              void add(files);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (suggestions.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                setChosen((at) => (at + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
                return;
              }
              if (suggestions.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
                event.preventDefault();
                mention(suggestions[chosen % suggestions.length]!);
                return;
              }
              if (event.key === "Escape" && replying) onCancelReply();
              if (event.key === "Enter" && !event.shiftKey && !handheld()) {
                event.preventDefault();
                void send();
              }
            }}
            className="field-sizing-content max-h-48 min-h-6 min-w-0 flex-1 resize-none bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          <EmojiPicker onPick={insert} onSticker={(sticker) => void onSend(stickerCode(sticker.id), [], []).catch((error: unknown) => setProblem(reason(error)))} returnTo={field}>
            <Button size="icon-sm" variant="ghost" aria-label={t("Emoji and stickers")} title={t("Emoji and stickers")} disabled={Boolean(disabled)}>
              <SmileIcon />
            </Button>
          </EmojiPicker>
          {text.trim() === "" && pending.length === 0 && !busy ? (
            <Button size="icon-sm" variant="ghost" aria-label={t("Record a voice message")} title={t("Record a voice message")} disabled={Boolean(disabled)} onClick={() => void startRecording()}>
              <MicIcon />
            </Button>
          ) : (
            <Button size="icon-sm" variant="ghost" aria-label={t("Send")} disabled={busy || Boolean(disabled)} onClick={() => void send()}>
              {busy ? <Spinner size="sm" /> : <SendHorizontalIcon />}
            </Button>
          )}
        </div>
        )}
      </div>
      {problem !== null ? <p role="alert" className="mt-1 text-xs text-destructive-foreground">{problem}</p> : null}
    </div>
  );
}

/** One chat with its composer: the channel's, or a topic's. */
function ChatPane({ chat, state, channel, topic, people, topicOf, onStartTopic, onOpenTopic, onContext, placeholder, intro, disabled }: { chat: OrgChat; state: ChatSnapshot; channel: string; topic: string | null; people: ChatPeople; topicOf: (id: string) => Topic | undefined; onStartTopic: ((message: ChatMessage) => void) | null; onOpenTopic: (topic: string) => void; onContext: ((message: ChatMessage) => void) | null; placeholder: string; intro: ReactNode; disabled?: string | null }) {
  const thread = threadOf(channel, topic);
  const [replying, setReplying] = useState<ChatMessage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [dropped, setDropped] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const open = () => void chat.open(thread);
    open();
    chat.look(thread, true);
    setReplying(null);
    setProblem(null);
    window.addEventListener("focus", open);
    return () => {
      window.removeEventListener("focus", open);
      chat.look(thread, false);
    };
  }, [chat, thread]);

  const wasLive = useRef(state.live);
  useEffect(() => {
    if (state.live && !wasLive.current) {
      setProblem(null);
      forgetProblems();
    }
    wasLive.current = state.live;
  }, [state.live]);

  const typing = typers(state, thread, now);
  useEffect(() => {
    if (Object.keys(state.typing[thread] ?? {}).length === 0) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [state.typing, thread]);

  const failed = (error: unknown) => setProblem(reason(error));
  const actions: Actions = {
    onReply: setReplying,
    onTopic: onStartTopic,
    onOpenTopic,
    onEdit: (message, body) => chat.edit(message.id, body),
    onDelete: (message) => void chat.remove(message).catch(failed),
    onReact: (message, emoji, on) => void chat.react(message.id, emoji, on).catch(failed),
    onContext,
  };

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragOver={(event) => {
        if (disabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (disabled) return;
        event.preventDefault();
        setDragging(false);
        setDropped([...event.dataTransfer.files]);
      }}
    >
      {dragging ? (
        <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/85 backdrop-blur-sm">
          <PaperclipIcon className="size-8 text-primary" />
          <p className="text-sm font-semibold">{t("Drop to attach")}</p>
          <p className="text-xs text-muted-foreground">{t("Pictures, voice messages and files up to 5 MB")}</p>
        </div>
      ) : null}
      {problem !== null ? (
        <p role="alert" className="mx-4 mt-2 flex items-center gap-2 rounded-lg bg-error-surface px-3 py-1.5 text-xs text-destructive-foreground">
          <span className="flex-1">{problem}</span>
          <button type="button" className="underline" onClick={() => setProblem(null)}>
            {t("Dismiss")}
          </button>
        </p>
      ) : null}
      <Messages chat={chat} state={state} thread={thread} people={people} topicOf={topicOf} actions={actions} intro={intro} />
      <Composer
        key={thread}
        thread={thread}
        placeholder={placeholder}
        people={people}
        replying={replying}
        dropped={dropped}
        disabled={disabled ?? null}
        onCancelReply={() => setReplying(null)}
        onTyping={() => chat.typed(channel, topic)}
        onSend={async (body, mentions, files) => {
          const uploaded = await Promise.all(files.map((item) => hub().upload(channel, item.file)));
          await chat.send(channel, topic, { body, replyTo: replying?.id ?? null, mentions, attachments: uploaded.map((item) => item.id) });
          setReplying(null);
        }}
      />
      <Typing names={typing.map((account) => nameOf(account, people.members, people.profiles))} />
    </div>
  );
}

function NewTopicDialog({ from, onCreate, onClose }: { from: ChatMessage | null; onCreate: (title: string, body: string | null) => Promise<void>; onClose: () => void }) {
  const [title, setTitle] = useState(() => (from ? wordsOf(from.body).split("\n")[0]!.slice(0, 60) : ""));
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const create = async () => {
    if (title.trim() === "" || busy) return;
    setBusy(true);
    try {
      await onCreate(title.trim(), body.trim() || null);
      onClose();
    } catch (error) {
      setProblem(reason(error));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Start a topic")}</DialogTitle>
          <DialogDescription>{from ? t("A topic keeps a conversation about this message in its own chat.") : t("A topic is a conversation of its own inside the channel.")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <DialogPanel className="flex flex-col gap-3">
            {from ? <p className="line-clamp-3 rounded-lg border-s-2 border-primary bg-muted/40 px-3 py-2 text-xs whitespace-pre-wrap">{wordsOf(from.body)}</p> : null}
            <label className="flex flex-col gap-1.5 text-xs font-medium">
              {t("Topic name")}
              <Input autoFocus maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium">
              {t("First message (optional)")}
              <Input maxLength={4000} value={body} onChange={(event) => setBody(event.target.value)} />
            </label>
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={busy || title.trim() === ""}>
              {busy ? <Spinner size="sm" /> : null}
              {t("Create topic")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function TopicList({ topics, active, onOpen, onNew }: { topics: Topic[] | undefined; active: string | null; onOpen: (topic: string) => void; onNew: () => void }) {
  const [archived, setArchived] = useState(false);
  const shown = (topics ?? []).filter((topic) => (topic.archived_at != null) === archived);
  return (
    <div className="dropdown-glass flex max-h-[28rem] w-[22rem] max-w-[calc(100vw-1rem)] flex-col rounded-xl shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <MessagesSquareIcon className="size-4 text-muted-foreground" />
        <p className="flex-1 text-sm font-semibold">{t("Topics")}</p>
        <Button size="xs" onClick={onNew}>
          <PlusIcon /> {t("New topic")}
        </Button>
      </div>
      <div className="flex gap-1 px-3 pt-2">
        {[false, true].map((value) => (
          <button key={String(value)} type="button" onClick={() => setArchived(value)} className={cn("rounded-md px-2 py-0.5 text-xs", archived === value ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/60")}>
            {value ? t("Archived") : t("Active")}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {topics === undefined ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : shown.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">{archived ? t("No archived topics") : t("No topics yet. Start one from any message.")}</p>
        ) : (
          shown.map((topic) => (
            <button key={topic.id} type="button" onClick={() => onOpen(topic.id)} className={cn("flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-start hover:bg-accent/70", active === topic.id && "bg-accent")}>
              <span className="w-full truncate text-sm font-medium">{topic.title}</span>
              <span className="text-2xs text-muted-foreground">
                {messages(topic.message_count)} · {when(topic.last_message_at ?? topic.created_at)}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

const ONLINE = new Set(["online", "idle", "dnd"]);

/** A channel's sessions, for the people column: who has how many, and whose agent works now. */
export interface ChannelSessions {
  rooms: SharedRoom[];
  active: string | null;
  onNew: () => void;
  /** Mission control, showing this channel's sessions. */
  onAll: () => void;
}

// A channel's people beside its chat. Its sessions are in the sidebar, under the channel; here, the
// people whose agent works now come first, with what it does, then the rest by presence.
function MemberList({ people, sessions }: { people: ChatPeople; sessions?: ChannelSessions }) {
  const cards = useMission();
  const visits = useVisits();
  const cardOf = new Map(cards.map((card) => [card.room, card]));
  const presence = (account: string) => people.profiles[account]?.presence ?? "offline";
  const sorted = [...people.members].sort((a, b) => a.name.localeCompare(b.name));
  const rooms = sessions?.rooms ?? [];
  const theirs = (account: string) => rooms.filter((room) => room.owner_account_id === account);
  // The session a person's agent works in now, as everything else shows it (ADR 0040).
  const working = (account: string) =>
    theirs(account).find((room) => {
      const state = roomState(room, cardOf.get(room.id), sessions?.active === room.id ? Date.now() : visits.seen[room.id], visits.finished[room.id]);
      return state === "running" || state === "waiting";
    });
  const doing = (room: SharedRoom) => {
    const card = cardOf.get(room.id);
    return card?.doing ? t(card.doing.text, { thing: card.doing.thing }) : (roomActivity(room.activity) ?? room.title ?? t("New session"));
  };
  const atWork = sorted.filter((member) => working(member.account_id) !== undefined);
  const rest = sorted.filter((member) => !atWork.includes(member));
  const groups = [
    ...(sessions ? [{ label: t("At work"), items: atWork }] : []),
    { label: t("Online"), items: (sessions ? rest : sorted).filter((member) => ONLINE.has(presence(member.account_id))) },
    { label: t("Offline"), items: (sessions ? rest : sorted).filter((member) => !ONLINE.has(presence(member.account_id))) },
  ];
  return (
    <aside aria-label={t("Members")} className="hidden w-60 shrink-0 overflow-y-auto border-s bg-sidebar/40 px-2 py-3 [--ring-bg:var(--color-background)] lg:block phone:absolute phone:inset-0 phone:z-20 phone:block phone:w-full phone:border-s-0 phone:bg-background">
      {sessions ? (
        <div className="flex items-center gap-2 px-2 pb-2">
          <p className="min-w-0 flex-1 truncate text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{t("People")} · {people.members.length}</p>
          {shell().can.host ? (
            <Button size="icon-xs" variant="ghost" title={t("New session here")} aria-label={t("New session here")} onClick={sessions.onNew}>
              <PlusIcon />
            </Button>
          ) : null}
        </div>
      ) : null}
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <section key={group.label} className="mb-4">
            <p className="px-2 pb-1 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
              {group.label} — {group.items.length}
            </p>
            {group.items.map((member) => {
              const profile = people.profiles[member.account_id];
              const away = !ONLINE.has(presence(member.account_id));
              const at = working(member.account_id);
              const count = theirs(member.account_id).length;
              return (
                <PersonPopover
                  key={member.account_id}
                  side="left"
                  profile={profile}
                  member={member}
                  account={member.account_id}
                  mine={member.account_id === people.me}
                  onEdit={people.onEditProfile}
                  trigger={
                    <button type="button" className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start hover:bg-accent/60", away && !at && "opacity-45 hover:opacity-100")}>
                      <PersonAvatar profile={profile} account={member.account_id} name={member.name} size={32} presence={presence(member.account_id)} />
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-sm font-medium", member.role === "owner" && "text-warning")}>{member.name}</span>
                        {at ? (
                          <span className="room-shimmer block truncate text-2xs text-success">{doing(at)}</span>
                        ) : profile?.custom_status?.text || profile?.custom_status?.emoji ? (
                          <span className="block truncate text-2xs text-muted-foreground">
                            {profile.custom_status.emoji} {profile.custom_status.text}
                          </span>
                        ) : null}
                      </span>
                      {count > 0 ? (
                        <span title={t("{count} {count:session|sessions} in this channel", { count })} className="flex shrink-0 items-center gap-0.5 text-2xs tabular-nums text-muted-foreground">
                          <SquareTerminalIcon className="size-3" />
                          {count}
                        </span>
                      ) : null}
                    </button>
                  }
                />
              );
            })}
          </section>
        ),
      )}
      {sessions && sessions.rooms.length > 0 ? (
        <Button size="xs" variant="outline" className="mt-1 w-full" onClick={sessions.onAll}>
          <LayoutGridIcon /> {t("All sessions in this channel")} · {sessions.rooms.length}
        </Button>
      ) : null}
    </aside>
  );
}

export function ChannelChat({ chat, channel, topic, people, onTopic, onContext, direct, onInvite, onShare, rooms, tasks, files }: {
  chat: OrgChat;
  channel: HubChannel;
  topic: string | null;
  people: ChatPeople;
  onTopic: (topic: string | null) => void;
  onContext: (from: ChatMessage | null) => void;
  /** Direct messages shown in place of a channel: their face, and no channel context. */
  direct?: { face: (size: number) => React.ReactNode; group: boolean };
  /** First moves offered at the start of a channel: bring people in, share a session. */
  onInvite?: () => void;
  onShare?: () => void;
  /** A channel's sessions, shown beside its chat with their people in place of the member list (ADR 0040). */
  /** A channel's sessions, counted by person beside its chat (ADR 0040). */
  rooms?: ChannelSessions;
  /** The channel's tasks, beside its chat (ADR 0057); not for direct messages. */
  tasks?: TaskHost & { shown: boolean; onShow: (shown: boolean) => void };
  /** The channel's files (ADR 0062), under the same rule. */
  files?: FilesHost & { shown: boolean; onShow: (shown: boolean) => void };
}) {
  // This view reads the whole chat: it is the one that shows each message and typing mark.
  const state = useChat(chat, (snapshot) => snapshot);
  const phone = usePhone();
  // On a phone the list covers the chat, so it is shut until asked for.
  // Beside the chat where the window is wide enough; on a narrow window or a phone it lies over the chat, so it starts shut.
  const [members, setMembers] = useState(() => !phone && window.matchMedia("(min-width: 64rem)").matches);
  const [starting, setStarting] = useState<{ from: ChatMessage | null } | null>(null);
  const [listing, setListing] = useState(false);
  const [removing, setRemoving] = useState<Topic | null>(null);
  const topics = state.topics[channel.id];
  // The topic and the member list share the column beside the chat: the list is seen only while no topic is open.
  // Asked for with the chat on screen too: what waits for this person is counted on the tab.
  const list = useTaskList(tasks === undefined ? null : channel.id, { list: "now" }, state.tasksAt, 100);
  // A hub without tasks shows no tab for them.
  const tabs = tasks !== undefined && !list.missing && (list.counts !== null || tasks.shown);
  const tasksShown = tabs && tasks.shown && topic === null;
  // Asked for one file only: whether this hub has files at all.
  const probe = useFileList(files === undefined ? null : channel.id, NO_QUERY, 0, 1);
  const hasFiles = files !== undefined && !probe.missing && (probe.items !== null || files.shown);
  const filesShown = hasFiles && files.shown && topic === null;
  const [creatingTask, setCreatingTask] = useState(false);
  const [reading, setReading] = useState<TeamTask | null>(null);
  // A task asked for from elsewhere opens with the list, which the reading covers. Its remarks are kept.
  const wanted = tasks?.open;
  useEffect(() => {
    if (wanted !== undefined) setReading(null);
  }, [wanted]);
  // Work anybody may go on with is said in the chat too, until somebody takes it (ADR 0063).
  const free = tasks === undefined ? [] : (list.items ?? []).filter((task) => waitingHandoff(task)?.to == null && handedTo(task, people.me));
  const [asked, setAsked] = useState<string | undefined>();
  const membersShown = members && topic === null && !tasksShown && !filesShown;
  const toggleMembers = () => {
    if (topic !== null) {
      onTopic(null);
      setMembers(true);
    } else setMembers((shown) => !shown);
  };
  usePhoneBack(membersShown, () => setMembers(false));
  usePhoneBack(topic !== null, () => onTopic(null));

  useEffect(() => {
    void chat.loadTopics(channel.id).catch(() => undefined);
  }, [chat, channel.id]);

  const topicOf = (id: string) => topics?.find((item) => item.id === id);
  const open = topic === null ? undefined : topicOf(topic);
  const archived = channel.archived_at !== null ? t("This channel is archived") : null;

  if (tasksShown && reading !== null && reading.channel_id === channel.id && tasks.read !== null) {
    return <TaskReading key={reading.id} task={reading} people={people} folders={tasks.folders} pickFolder={tasks.pickFolder} read={tasks.read} tasksAt={state.tasksAt} onClose={() => setReading(null)} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="drag-region @container flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b px-4">
        <BackButton />
        {direct ? direct.face(22) : <HashIcon className="size-5 shrink-0 text-muted-foreground" />}
        <h1 className="min-w-0 truncate text-sm font-semibold">{channel.name}</h1>
        {direct ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground" title={t("Only the people in this conversation see it, admins included.")}>
            <LockIcon className="size-3" /> {t("Private")}
          </span>
        ) : null}
        {channel.description ? (
          <>
            <span className="h-4 w-px bg-border phone:hidden" />
            <p className="min-w-0 truncate text-xs text-muted-foreground phone:hidden">{channel.description}</p>
          </>
        ) : null}
        {tabs || hasFiles ? (
          <div className="no-drag shrink-0 [&_button]:flex-none [&_button]:px-3 @max-[34rem]:[&_button]:px-2">
            <Segmented
              label={t("What of the channel is shown")}
              value={tasksShown ? "tasks" : filesShown ? "files" : "chat"}
              options={[{ id: "chat", label: t("Chat") }, ...(tabs ? [{ id: "tasks", label: t("Tasks"), count: { value: list.counts?.waiting_for_me ?? 0, title: t("Tasks offered to you") } }] : []), ...(hasFiles ? [{ id: "files", label: t("Files") }] : [])]}
              onChange={(id) => {
                if (topic !== null) onTopic(null);
                if (id === "files") files?.onShow(true);
                else if (id === "tasks") tasks?.onShow(true);
                else (files ?? tasks)?.onShow(false);
              }}
            />
          </div>
        ) : null}
        <span className="flex-1" />
        {!state.live && state.error !== null ? <span className="no-drag text-2xs text-warning" title={reason(state.error)}>{t("Reconnecting…")}</span> : null}
        <div className="no-drag flex items-center gap-0.5">
          {tasksShown && archived === null ? (
            <Button size="sm" className="me-1.5" title={t("New task")} onClick={() => setCreatingTask(true)}>
              <PlusIcon /> <span className="phone:sr-only @max-[34rem]:sr-only">{t("New task")}</span>
            </Button>
          ) : null}
          {direct ? null : (
            <Button size="icon-sm" variant="ghost" title={t("Channel pages")} aria-label={t("Channel pages")} onClick={() => onContext(null)}>
              <BookOpenIcon />
            </Button>
          )}
          <Popover.Root open={listing} onOpenChange={setListing}>
            <Popover.Trigger render={<Button size="icon-sm" variant={listing ? "secondary" : "ghost"} title={t("Topics")} aria-label={t("Topics")} />}>
              <MessagesSquareIcon />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-[130]">
                <Popover.Popup className="outline-none">
                  <TopicList
                    topics={topics}
                    active={topic}
                    onOpen={(id) => {
                      setListing(false);
                      onTopic(id);
                    }}
                    onNew={() => {
                      setListing(false);
                      setStarting({ from: null });
                    }}
                  />
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
          {tasksShown || filesShown ? null : (
            <Button size="icon-sm" variant={membersShown ? "secondary" : "ghost"} title={t("Member list")} aria-label={t("Member list")} aria-pressed={membersShown} onClick={toggleMembers}>
              <UsersIcon />
            </Button>
          )}
        </div>
      </header>
      {tasksShown ? (
        <TasksTab key={channel.id} channel={channel} people={people} host={asked === undefined ? tasks : { ...tasks, open: asked, onOpened: () => setAsked(undefined) }} list={list} at={state.tasksAt} writable={archived === null} creating={creatingTask} onCreating={setCreatingTask} onRead={setReading} />
      ) : filesShown ? (
        <FilesTab key={channel.id} channel={channel} people={people} host={files} at={state.filesAt} contextAt={state.contextAt} writable={archived === null} />
      ) : (
      <>
      {free.length > 0 && topic === null ? <FreeWork tasks={free} people={people} onOpen={(id) => { setAsked(id); tasks?.onShow(true); }} /> : null}
      <div className="relative flex min-h-0 flex-1">
        <ChatPane
          chat={chat}
          state={state}
          channel={channel.id}
          topic={null}
          people={people}
          topicOf={topicOf}
          onStartTopic={archived ? null : (message) => setStarting({ from: message })}
          onOpenTopic={onTopic}
          onContext={archived ? null : onContext}
          placeholder={direct ? t("Message {name}", { name: channel.name }) : t("Message #{channel}", { channel: channel.name })}
          disabled={archived}
          intro={
            direct ? (
              <div className="px-4 pt-10 pb-4">
                {direct.face(64)}
                <h2 className="mt-4 text-2xl font-bold">{channel.name}</h2>
                <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                  <LockIcon className="size-3.5" />
                  {direct.group ? t("The start of this group. Only its members see it, admins included.") : t("The start of your conversation with {name}. Only the two of you see it.", { name: channel.name })}
                </p>
              </div>
            ) : (
            <div className="px-4 pt-10 pb-4">
              <span className="flex size-16 items-center justify-center rounded-full bg-muted">
                <HashIcon className="size-9" />
              </span>
              <h2 className="mt-3 text-2xl font-bold">{t("Welcome to #{channel}!", { channel: channel.name })}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{t("This is the start of the #{channel} channel.", { channel: channel.name })}</p>
              {archived || (state.threads[channel.id]?.items.length ?? 0) > QUIET ? null : (
                <>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {onInvite ? (
                      <Button variant="outline" size="sm" onClick={onInvite}>
                        <UsersIcon /> {t("Invite people")}
                      </Button>
                    ) : null}
                    {onShare ? (
                      <Button variant="outline" size="sm" onClick={onShare}>
                        <MonitorIcon /> {t("Share a session here")}
                      </Button>
                    ) : null}
                    <Button variant="outline" size="sm" onClick={() => onContext(null)}>
                      <BookPlusIcon /> {t("Write a page for the team")}
                    </Button>
                  </div>
                  {people.plural ? <p className="mt-3 text-xs text-muted-foreground">{t("Mention @Plural in a message, and it answers here from the chat and the team's pages.")}</p> : null}
                </>
              )}
            </div>
            )
          }
        />
        {topic !== null ? (
          <section aria-label={open?.title ?? t("Topic")} className="flex w-[min(26rem,45%)] shrink-0 flex-col border-s [--ring-bg:var(--color-background)] phone:absolute phone:inset-0 phone:z-20 phone:w-full phone:border-s-0 phone:bg-background">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
              <MessagesSquareIcon className="size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0 flex-1 truncate text-sm font-semibold">{open?.title ?? t("Topic")}</p>
              {open && (open.created_by === people.me || people.manages) ? (
                <>
                  <Button size="icon-xs" variant="ghost" title={open.archived_at ? t("Reopen topic") : t("Archive topic")} aria-label={open.archived_at ? t("Reopen topic") : t("Archive topic")} onClick={() => void chat.archiveTopic(open, open.archived_at == null)}>
                    {open.archived_at ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                  </Button>
                  <Button size="icon-xs" variant="ghost" title={t("Delete topic")} aria-label={t("Delete topic")} onClick={() => setRemoving(open)}>
                    <Trash2Icon />
                  </Button>
                </>
              ) : null}
              <Button size="icon-xs" variant="ghost" title={t("Close topic")} aria-label={t("Close topic")} onClick={() => onTopic(null)}>
                <XIcon />
              </Button>
            </div>
            <ChatPane
              chat={chat}
              state={state}
              channel={channel.id}
              topic={topic}
              people={people}
              topicOf={topicOf}
              onStartTopic={null}
              onOpenTopic={onTopic}
              onContext={archived ? null : onContext}
              placeholder={t("Message {topic}", { topic: open?.title ?? t("Topic") })}
              disabled={open?.archived_at ? t("This topic is archived") : archived}
              intro={
                <div className="px-4 pt-6 pb-2">
                  <span className="flex size-10 items-center justify-center rounded-full bg-muted">
                    <MessagesSquareIcon className="size-5" />
                  </span>
                  <h2 className="mt-2 text-lg font-bold">{open?.title}</h2>
                  {open ? <p className="text-xs text-muted-foreground">{t("Started by {name}", { name: nameOf(open.created_by, people.members, people.profiles) })}</p> : null}
                </div>
              }
            />
          </section>
        ) : members ? (
          <MemberList people={people} sessions={direct ? undefined : rooms} />
        ) : null}
      </div>
      </>
      )}
      {starting !== null ? (
        <NewTopicDialog
          from={starting.from}
          onClose={() => setStarting(null)}
          onCreate={async (title, body) => {
            const made = await chat.startTopic(channel.id, title, starting.from?.id ?? null, body);
            onTopic(made.id);
          }}
        />
      ) : null}
      <ConfirmDelete
        open={removing !== null}
        title={t("Delete this topic?")}
        description={t("“{topic}” and all its messages are deleted for everyone. The message it started from stays. This cannot be undone.", { topic: removing?.title ?? "" })}
        action={t("Delete topic")}
        onConfirm={async () => {
          if (removing === null) return;
          await chat.deleteTopic(removing);
          if (topic === removing.id) onTopic(null);
        }}
        onClose={() => setRemoving(null)}
      />
    </div>
  );
}
