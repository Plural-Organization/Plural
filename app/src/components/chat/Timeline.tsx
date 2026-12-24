// The session's feed laid out like T3 Code's timeline (https://github.com/pingdotgg/t3code, MIT
// License): the host's own turns right-aligned in a bubble, the agent's answers as open prose,
// tool calls as compact work rows, and the room's people with their names.
import { restoredFiles } from "~/lib/restore";
import { segments, type Activity as Current, type FeedItem } from "@plural/client";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronRightIcon,
  FileClockIcon,
  FileDiffIcon,
  FileTextIcon,
  FoldVerticalIcon,
  GlobeIcon,
  InfoIcon,
  SearchIcon,
  MessageSquareIcon,
  SquareTerminalIcon,
  CircleHelpIcon,
  WrenchIcon,
  XIcon,
  PanelRightOpenIcon,
  ReplyIcon,
  SparklesIcon,
} from "lucide-react";
import { createContext, memo, use, useCallback, useMemo, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Spinner } from "../ui/spinner";
import { Markdown } from "./Markdown";
import { useSmoothText } from "./smoothText";
import { DocCard, OpenDoc } from "./DocCard";
import { AddedTaskList } from "../hub/tasks/AgentTasks";
import { FileLinkButton, SentFile } from "../hub/files/parts";
import { linkedParts, namedFiles, SEND_FILE } from "~/lib/files";
import { addedTasks, ATTACH_FILES, CREATE_TASKS } from "~/lib/taskCalls";
import { docTitle, isDocument, lineCount, toolDoc } from "~/lib/canvas";
import { CONTEXT_TOOLS, toolKind, workSummary } from "~/lib/work";
import { looksLikeDiff, parseDiff } from "~/lib/diff";
import { DiffStats, DiffView } from "./DiffView";
import { CodeLine, CopyButton, useHighlight } from "./CodeBlock";
import { Critter } from "../details/Crew";
import { Activity } from "./Activity";
import { PromptActions, type BranchAction, type VersionStep } from "./PromptActions";
import { MessageFiles, shownPictures, type FileRef } from "./MessageFiles";
import { PromptEditor, type EditDraft } from "./PromptEditor";
import { Mentioned, type MentionName } from "./Mentioned";
import { OrgProfiles } from "../hub/people";
import { lang, t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { asPluralTool, changedFiles, importedFrom, isNoise, summary, verb, type Imported } from "./work";

/** The host's branching of the session from a prompt; null for people who cannot branch it. */
export interface Branching {
  onBranch: BranchAction;
  /** The prompt a branch is being made from now, and how. */
  pending: { promptId: string; retry: boolean } | null;
}

/** The host's way back for files: the prompts after which the agent changed some, and the asking about it. */
export interface Restoring {
  after: ReadonlySet<string>;
  onRestore: (promptId: string) => void;
}

/** Editing your own prompt into a new version; null where you cannot (a guest of someone else's session). */
export interface Editing {
  editingId: string | null;
  /** An edit on its way: the fork being made and opened, or what went wrong. */
  pending: { promptId: string; draft: EditDraft; busy: boolean; error: string | null } | null;
  running: boolean;
  /** Connected to the session: a fork needs the host. */
  online: boolean;
  onStart: (promptId: string) => void;
  onCancel: () => void;
  onSend: (promptId: string, draft: EditDraft) => void;
}

/** What the timeline shows on messages beyond the feed: their files, versions and edits. */
export interface MessageExtras {
  filesOf: (promptId: string) => FileRef[] | null;
  fetch: (attachmentId: string) => void;
  /** Feed notes that repeat what a message already shows. */
  hidden: ReadonlySet<string>;
  openPictures: (pictures: FileRef[], index: number) => void;
  versionsOf: (promptId: string) => VersionStep | null;
  editing: Editing | null;
  restoring: Restoring | null;
  /** Opens a document of the session in the canvas beside the chat. */
  openDoc: (id: string) => void;
  /** Answers a colleague's message: tags them and quotes it in the box; null where this person cannot write. */
  reply: ((name: string, text: string) => void) | null;
  /** Who a message can tag here, so each `@name` shows in colour. */
  names: readonly MentionName[];
}

/** Shown on hover (always on touch): answers the message without typing the tag by hand. */
function ReplyButton({ onReply, className }: { onReply: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onReply}
      title={t("Reply")}
      aria-label={t("Reply")}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 group-hover/chat:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none",
        className,
      )}
    >
      <ReplyIcon className="size-3.5" />
    </button>
  );
}

type Item<K extends FeedItem["kind"]> = Extract<FeedItem, { kind: K }>;

// Everyone gets a soft orb of colour, the same one every time for the same person, as on plrl.host.
export const ORBS: [string, string, string][] = [
  ["#b4e1ee", "#35b6e6", "#6c63f2"],
  ["#b6ecd0", "#3fcf8e", "#2f7fe0"],
  ["#d9c8f5", "#a56cf0", "#5b45e6"],
  ["#f7d9bd", "#f59a4a", "#e0503a"],
  ["#f6c9d6", "#ee6a9a", "#a13fd8"],
  ["#f3ecb4", "#e8c53a", "#39b57a"],
  ["#c5d4f7", "#5a86f0", "#30c4c0"],
  ["#f4c7bd", "#ea6a4f", "#d9367a"],
  ["#c9f0e6", "#34c7a8", "#8a5cf0"],
  ["#e6d3f2", "#c76ee0", "#ec6a7a"],
  ["#d6e9b8", "#8ccb45", "#2fa8c9"],
];

export function orbStyle(index: number, hash = index * 7): CSSProperties {
  const [base, middle, core] = ORBS[index % ORBS.length]!;
  return { background: `radial-gradient(circle at ${54 + (hash % 24)}% ${58 + (hash % 19)}%, ${core} 0, ${middle} 34%, transparent 68%), ${base}` };
}

export function orbFor(seed: string): CSSProperties {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const [base, middle, core] = ORBS[hash % ORBS.length]!;
  return { background: `radial-gradient(circle at ${54 + (hash % 24)}% ${58 + (hash % 19)}%, ${core} 0, ${middle} 34%, transparent 68%), ${base}` };
}

/** The account behind a participant of the room, when they came with one: their picture shows instead of an orb. */
export const RoomAccounts = createContext<(participant: string) => string | null>(() => null);

const HUB_PARTICIPANT = "p_hub_";
const accountReaders = new Map<string, (participant: string) => string | null>();
/** Who is behind each participant: one who came through the hub carries their account in their id; the host's seat is `host`'s. Kept per host so rows do not draw again. */
export function roomAccounts(host: string | null): (participant: string) => string | null {
  const key = host ?? "";
  let found = accountReaders.get(key);
  if (found === undefined) {
    found = (participant) => (participant.startsWith(HUB_PARTICIPANT) ? participant.slice(HUB_PARTICIPANT.length) : participant === "p_host" ? host : null);
    accountReaders.set(key, found);
  }
  return found;
}

const CHIP = "inline-flex max-w-full min-w-0 items-center gap-1 rounded-md bg-foreground/[0.06] px-1.5 py-0.5 align-middle text-xs leading-4 font-medium text-foreground/80 ring-1 ring-foreground/10 ring-inset";

/** The command a message came from: a skill by its name, a plugin's command as typed. */
export function CommandChip({ via, className }: { via: string; className?: string }) {
  const skill = via.startsWith("skill:") ? via.slice("skill:".length) : null;
  if (via === "job") {
    return (
      <span title={t("A command it left running ended, nobody typed this")} className={cn(CHIP, className)}>
        <SquareTerminalIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        {t("Finished in the background")}
      </span>
    );
  }
  const Icon = skill === null ? SquareTerminalIcon : SparklesIcon;
  return (
    <span title={skill === null ? `/${via}` : t("The {name} skill", { name: skill })} className={cn(CHIP, className)}>
      <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className={cn("min-w-0 truncate", skill === null && "font-mono text-[11px]")}>{skill ?? `/${via}`}</span>
    </span>
  );
}

export function Avatar({ name, className, participant }: { name: string; className?: string; participant?: string }) {
  const account = use(RoomAccounts)(participant ?? "");
  const picture = account === null ? null : (use(OrgProfiles)[account]?.avatar ?? null);
  if (picture) return <img src={picture} alt="" title={name} draggable={false} className={cn("inline-block size-5 shrink-0 rounded-full object-cover", className)} />;
  return <span className={cn("inline-block size-5 shrink-0 rounded-full shadow-[inset_0_1px_1px_rgb(255_255_255/45%),0_1px_2px_rgb(0_0_0/30%)]", className)} style={orbFor(name)} title={name} aria-hidden />;
}

/** A message too long to read in passing: past about a screenful it folds. */
export function longMessage(text: string): boolean {
  return text.length > 1200 || text.split("\n").length > 14;
}

const UserRow = memo(function UserRow({ item, mine, branching, extras }: { item: Item<"user">; mine: boolean; branching: Branching | null; extras: MessageExtras | null }) {
  // A host before 0.3.0 names the files but not their ids: they show as cards.
  const files = extras?.filesOf(item.id) ?? (item.files ?? []).map((name, index): FileRef => ({ id: `${item.id}:${index}`, name, size: null, image: false, url: null, missing: false }));
  const fetch = extras?.fetch ?? (() => undefined);
  const [whole, setWhole] = useState(false);
  const bubble = useRef<HTMLDivElement>(null);
  const editing = mine && item.via == null ? (extras?.editing ?? null) : null;
  const pending = editing?.pending?.promptId === item.id ? editing.pending : null;
  const canRestore = extras?.restoring?.after.has(item.id) === true;
  const text = item.full ?? item.text;
  const ids = files.filter((file) => !file.id.startsWith(`${item.id}:`)).map((file) => file.id);
  if (editing !== null && (editing.editingId === item.id || pending?.error)) {
    return (
      <div className="flex flex-col items-end gap-1.5" data-prompt-id={item.id}>
        <PromptEditor
          key={pending?.error ?? "edit"}
          initial={pending?.draft ?? { text, files: ids }}
          files={files}
          running={editing.running}
          busy={pending?.busy ?? false}
          error={pending?.error ?? null}
          onCancel={editing.onCancel}
          onSend={(draft) => editing.onSend(item.id, draft)}
          onFetch={fetch}
        />
      </div>
    );
  }
  const shownText = pending ? pending.draft.text : item.text;
  const shownFiles = pending ? files.filter((file) => pending.draft.files.includes(file.id)) : files;
  const pictures = shownPictures(shownFiles);
  const versions = extras?.versionsOf(item.id) ?? null;
  return (
    <div className={cn("group flex flex-col gap-1.5", mine ? "items-end" : "items-start")} data-prompt-id={item.id}>
      {!mine ? (
        <div className="flex max-w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Avatar name={item.name} participant={item.participantId} />
          <span className="min-w-0 truncate font-medium text-foreground/80" title={item.name}>{item.name}</span>
          {item.role !== "host" ? <span className="text-guest-foreground">{t("guest")}</span> : null}
          {item.viaProposal ? <span>· {t("approved by the host")}</span> : null}
          {item.viaInbox ? <span>· {t("from the host's inbox")}</span> : null}
          {extras?.reply ? <ReplyButton className="size-5" onReply={() => extras.reply?.(item.name, shownText)} /> : null}
        </div>
      ) : null}
      {shownFiles.length > 0 ? <MessageFiles files={shownFiles} mine={mine} onFetch={fetch} onOpen={extras ? (id) => extras.openPictures(pictures, Math.max(0, pictures.findIndex((file) => file.id === id))) : undefined} /> : null}
      {shownText.trim() !== "" || item.via ? (
        <div
          className={cn(
            "min-w-0 max-w-[80%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word text-message-foreground transition-opacity duration-200",
            // Someone else's turn hangs off their name, like a reply in a thread.
            !mine && "ms-6.5 rounded-ss-md",
            item.role !== "host" && !mine ? "bg-guest-surface" : "bg-message",
            pending && "opacity-70",
          )}
          data-user-message-bubble=""
          ref={bubble}
        >
          {item.via ? <span className={cn("flex", shownText.trim() !== "" && "mb-1.5")}><CommandChip via={item.via} /></span> : null}
          {shownText.trim() === "" ? null : longMessage(shownText) && !whole ? (
            // A long message (a pasted log, a file) shows its start; the rest is a click away.
            <div className="max-h-64 overflow-hidden mask-b-from-60%">
              <MessageText text={shownText} anchor={item.id} names={extras?.names} />
            </div>
          ) : (
            <MessageText text={shownText} anchor={item.id} names={extras?.names} />
          )}
          {longMessage(shownText) ? (
            <button
              type="button"
              onClick={() => {
                // Folding a message read to its end would leave the view far below it, or pin it to the
                // feed's end: its top comes into view first, then it folds under the reader.
                if (whole && (bubble.current?.getBoundingClientRect().top ?? 0) < 0) bubble.current?.scrollIntoView({ block: "start" });
                setWhole(!whole);
              }}
              className="mt-1 text-xs font-medium text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              {whole ? t("Show less") : shownText.split("\n").length > 14 ? t("Show all {count} {count:line|lines}", { count: shownText.split("\n").length }) : t("Show more")}
            </button>
          ) : null}
        </div>
      ) : null}
      {pending ? (
        <p className="-mb-2 flex h-6 items-center gap-1.5 pe-1 text-2xs text-muted-foreground" role="status">
          <Spinner size="xs" />
          {t("Starting a new version…")}
        </p>
      ) : branching !== null || canRestore || editing !== null || (versions !== null && versions.total > 1) ? (
        <PromptActions
          promptId={item.id}
          text={text}
          mine={mine}
          busy={branching?.pending?.promptId === item.id ? (branching.pending.retry ? "retry" : "branch") : null}
          locked={(branching?.pending ?? null) !== null || (editing?.pending ?? null) !== null || editing?.online === false}
          onBranch={branching?.onBranch ?? null}
          onRestore={canRestore ? () => extras?.restoring?.onRestore(item.id) : null}
          onEdit={editing !== null ? () => editing.onStart(item.id) : null}
          versions={versions}
        />
      ) : null}
    </div>
  );
});

// A message's own text, with the parts it quotes set apart. `anchor` names it for the selections people share: the
// same words, in the same order, as on every other screen of the room.
/** Links to the team's files open them, and names stand out. */
function LinkedText({ text, names }: { text: string; names: readonly MentionName[] }) {
  return linkedParts(text).map((part, index) => (typeof part === "string" ? <Mentioned key={index} text={part} names={names} /> : <FileLinkButton key={index} id={part.id} name={part.name} />));
}

function MessageText({ text, anchor, names = [] }: { text: string; anchor: string; names?: readonly MentionName[] }) {
  return (
    <span className="block" data-anchor={anchor}>
      {segments(text).map((segment, index) =>
        segment.quote ? (
          <blockquote key={index} className="my-1 border-s-2 border-foreground/25 ps-2.5 text-muted-foreground">
            <LinkedText text={segment.text} names={names} />
          </blockquote>
        ) : (
          <span key={index} className="block">
            <LinkedText text={segment.text} names={names} />
          </span>
        ),
      )}
    </span>
  );
}

const ChatRow = memo(function ChatRow({ item, onReply, names }: { item: Item<"chat">; onReply: ((name: string, text: string) => void) | null; names?: readonly MentionName[] }) {
  return (
    <div className={cn("group/chat flex items-start gap-1.5", item.mine && "flex-row-reverse")}>
      <Avatar name={item.name} participant={item.authorId} />
      <div className={cn("flex min-w-0 max-w-[75%] flex-col items-start gap-1.5", item.mine && "items-end")}>
        <div className="flex min-h-5 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">{item.mine ? t("You") : item.name}</span>
          {item.toName ? <span>{t("to {name}", { name: item.toName })}</span> : null}
          {item.agentSees ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground" title={t("The agent reads this before its next run")}>
              <MessageSquareIcon className="size-3" /> {t("the agent reads it")}
            </span>
          ) : null}
        </div>
        <div
          className={cn(
            "w-fit max-w-full rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word ring-1 ring-inset",
            item.mine ? "rounded-se-md" : "rounded-ss-md",
            item.mentioned ? "bg-primary/8 ring-primary/35" : item.mine ? "bg-message text-message-foreground ring-transparent" : "bg-card/80 ring-foreground/8",
          )}
        >
          <MessageText text={item.text} anchor={item.id} names={names} />
        </div>
      </div>
      {!item.mine && onReply !== null ? <ReplyButton className="mt-6.5" onReply={() => onReply(item.name, item.text)} /> : null}
    </div>
  );
});

// Each page in a context tool's answer starts "## <icon> <title> · page <id> · <scope>", and names
// the section that matched after it when the hub cut the page: "… · section Roles > Scribe".
const PAGE_HEADING = /^## (.+?) · page (ctx_[A-Za-z0-9]+) · (organization|channel)(?: · section .+)?$/gm;

/** The organization's pages a context tool's answer named, once each. */
export function reliedOn(output: string): { id: string; title: string; scope: string }[] {
  const pages = new Map<string, { id: string; title: string; scope: string }>();
  for (const match of output.matchAll(PAGE_HEADING)) pages.set(match[2]!, { id: match[2]!, title: match[1]!, scope: match[3]! });
  return [...pages.values()];
}

// What a connected service found is named "## <title> · <connector> connector", with its link
// after it when the service gave one (ADR 0036).
const FOUND_HEADING = /^## .+? · ([a-z0-9][a-z0-9_-]{0,31}) connector(?: · \S+)?$/gm;

/** The connected services a search's answer has results from, each with how many. */
export function foundIn(output: string): { connector: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const match of output.matchAll(FOUND_HEADING)) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
  return [...counts].map(([connector, count]) => ({ connector, count }));
}

// Whole tool names only (see `toolKind`), so a tool named "unread_count" is not a file read.
const ICONS = { context: BookOpenIcon, terminal: SquareTerminalIcon, ask: CircleHelpIcon, edit: FileDiffIcon, search: SearchIcon, read: FileTextIcon, web: GlobeIcon, other: WrenchIcon };

function toolIcon(name: string) {
  return ICONS[toolKind(name)];
}

/** Which tool rows are open and which work groups are unfolded, kept above the groups so a group
 * that splits or regroups while the agent works does not snap its rows shut. */
interface Disclosure {
  /** `initial` is how it shows until someone toggles it: a failed step starts open. */
  isOpen: (id: string, initial?: boolean) => boolean;
  toggle: (id: string, initial?: boolean) => void;
}

function useDisclosure(): Disclosure {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = useCallback((id: string, initial = false) => open[id] ?? initial, [open]);
  const toggle = useCallback((id: string, initial = false) => setOpen((current) => ({ ...current, [id]: !(current[id] ?? initial) })), []);
  // One object until something opens or shuts, so the rows memoised on it hold.
  return useMemo(() => ({ isOpen, toggle }), [isOpen, toggle]);
}

/** A tool row under `rows`. A failed one starts open, so its error shows without a click, unless
 * `failOpen` is false: a failure the agent went past in an earlier turn waits for the click. */
function toolRow(item: Item<"tool">, rows: Disclosure, failOpen = true): ReactNode {
  const initial = failOpen && item.status === "failed";
  return <ToolRow key={item.id} item={item} open={rows.isOpen(item.id, initial)} initial={initial} onToggle={rows.toggle} />;
}

// A failed step shows the end of what it printed, where the error is.
const TAIL_LINES = 12;

// A file the agent read comes numbered, "     1  code" or "     1→code"; a line without a number is a note.
const NUMBERED = /^\s*(\d+)(?:→| {2}|\t)(.*)$/;

/** A read file's lines, numbers apart from the code, or null when the output is not one. */
export function readLines(output: string): { numbers: (string | null)[]; code: string } | null {
  const lines = output.replace(/\n+$/, "").split("\n");
  const found = lines.map((line) => NUMBERED.exec(line));
  if (found.filter((match) => match !== null).length < Math.max(1, lines.length - 2)) return null;
  return { numbers: found.map((match) => match?.[1] ?? null), code: lines.map((line, index) => found[index]?.[2] ?? line).join("\n") };
}

/** What a read file showed, coloured, with its line numbers in a gutter the copy leaves out. */
function ReadOutput({ lines, file }: { lines: { numbers: (string | null)[]; code: string }; file: string }) {
  const tokens = useHighlight(lines.code, file);
  return (
    <table className="border-collapse">
      <tbody>
        {lines.code.split("\n").map((line, index) =>
          lines.numbers[index] === null ? (
            <tr key={index}>
              <td colSpan={2} className="pt-1 text-muted-foreground">{line}</td>
            </tr>
          ) : (
            <tr key={index}>
              <td className="pe-3 text-end align-top text-muted-foreground/70 tabular-nums select-none">{lines.numbers[index]}</td>
              <td className="whitespace-pre">
                <CodeLine text={line} tokens={tokens?.[index]} />
              </td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

const ToolRow = memo(function ToolRow({ item, open, initial = false, onToggle }: { item: Item<"tool">; open: boolean; initial?: boolean; onToggle: Disclosure["toggle"] }) {
  const Icon = toolIcon(item.call.name);
  const body = item.status === "running" ? item.live : item.diff ?? item.output;
  // An edit's change, whether the host sent it as a diff or the tool wrote one as its output.
  const diffText = item.status === "running" ? null : (item.diff ?? (looksLikeDiff(item.output) ? item.output : null));
  const stats = useMemo(() => (diffText ? parseDiff(diffText) : null), [diffText]);
  // The agent's few words on a command stand in for it; the command itself opens with the output.
  const said = typeof item.call.args.description === "string" ? item.call.args.description.trim() : "";
  // The call names the file by its id; its name is in what came back.
  const subject = item.call.name === "file_read" || item.call.name === SEND_FILE ? (namedFiles(item.output)[0]?.name ?? item.call.subject) : item.call.subject;
  const shown = said !== "" ? `$ ${item.call.subject}${body.trim() !== "" ? `\n\n${body}` : ""}` : body;
  const canOpen = shown.trim() !== "";
  const failed = item.status === "failed";
  const running = item.status === "running";
  const showDiff = item.diff !== null && !running;
  const openDoc = use(OpenDoc);
  const asDoc = openDoc !== null && toolDoc(item) !== null;
  const pages = useMemo(() => (CONTEXT_TOOLS.test(item.call.name) && item.status === "ok" ? reliedOn(item.output) : []), [item.call.name, item.status, item.output]);
  const services = useMemo(() => (item.call.name === "context_search" && item.status === "ok" ? foundIn(item.output) : []), [item.call.name, item.status, item.output]);
  const [whole, setWhole] = useState(false);
  const bodyLines = body.replace(/\n+$/, "").split("\n");
  const tail = failed && !showDiff && !whole && bodyLines.length > TAIL_LINES;
  const read = useMemo(() => (item.call.name.toLowerCase() === "read" && item.status === "ok" && !showDiff ? readLines(item.output) : null), [item.call.name, item.status, item.output, showDiff]);
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-0.5">
      <button
        type="button"
        disabled={!canOpen}
        aria-expanded={canOpen ? open : undefined}
        onClick={() => onToggle(item.id, initial)}
        className={cn(
          "group/work flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px] text-muted-foreground outline-none transition-colors duration-150",
          "enabled:hover:bg-foreground/4 enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          open && "text-foreground",
        )}
        title={failed ? t("This call failed") : undefined}
      >
        <span className={cn("flex size-4 shrink-0 items-center justify-center", failed ? "text-tool-error-icon" : running ? "text-foreground" : "text-muted-foreground")}>
          {running ? <Spinner size="sm" /> : failed ? <XIcon className="size-3.5" /> : <Icon className="size-3.5" />}
        </span>
        <span hidden={said !== ""} className={cn("shrink-0 font-medium", running && "text-foreground", failed && "text-destructive-foreground")}>
          {said !== "" ? null : item.call.name === "ask_user" ? (running ? t("Asking") : t("Asked")) : item.call.name === "context_search" ? (services.length > 0 ? t("Searched the team's pages and services") : t("Searched the team's pages")) : item.call.name === "context_read" ? t("Read a team page") : failed && item.call.name === CREATE_TASKS ? (addedTasks(item.output).length > 0 ? t("Added only some of the tasks") : t("No task was added")) : verb(item.call.name, running)}
        </span>
        {said !== "" ? <span className={cn("min-w-0 truncate", running && "text-foreground", failed && "text-destructive-foreground")}>{said}</span> : <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={subject}>{subject}</span>}
        {stats && (stats.added > 0 || stats.removed > 0) ? <DiffStats added={stats.added} removed={stats.removed} /> : null}
        {canOpen ? (
          <ChevronRightIcon
            className={cn("ms-auto size-3.5 shrink-0 opacity-0 transition-[opacity,rotate] duration-150 group-hover/work:opacity-100 group-focus-visible/work:opacity-100 motion-reduce:transition-none", open && "rotate-90 opacity-100")}
          />
        ) : null}
      </button>
      {asDoc ? (
        <button
          type="button"
          onClick={() => openDoc!(item.id)}
          title={t("Open in the canvas")}
          aria-label={t("Open in the canvas")}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PanelRightOpenIcon className="size-3.5" />
        </button>
      ) : null}
      </div>
      {pages.length > 0 ? (
        <div className="ms-7 mb-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <span>{t("Relied on")}</span>
          {pages.map((page) => (
            <span key={page.id} title={page.scope === "organization" ? t("The organization's page") : t("The channel's page")} className="inline-flex max-w-60 items-center gap-1 rounded-md border bg-muted/50 px-1.5 py-0.5 text-foreground/85">
              <span className="truncate">{page.title}</span>
            </span>
          ))}
        </div>
      ) : null}
      {services.length > 0 ? (
        <div className="ms-7 mb-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <span>{t("Found in")}</span>
          {services.map((service) => (
            <span key={service.connector} title={t("A service connected to this channel")} className="inline-flex max-w-60 items-center gap-1 rounded-md border bg-muted/50 px-1.5 py-0.5 text-foreground/85">
              <span className="truncate">{service.connector}</span>
              <span className="tabular-nums text-muted-foreground">{service.count}</span>
            </span>
          ))}
        </div>
      ) : null}
      {open && canOpen && diffText ? (
        <div className="animate-reveal"><DiffView text={diffText} fallbackPath={item.call.subject} /></div>
      ) : open && canOpen ? (
        <>
        {tail ? (
          <button type="button" onClick={() => setWhole(true)} className="ms-7 mt-1 text-2xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            {t("Show all {count} {count:line|lines}", { count: bodyLines.length })}
          </button>
        ) : null}
        <div className="group/code relative ms-7 mt-1 mb-2 animate-reveal">
          <pre
            className={cn(
              "max-h-80 overflow-auto rounded-lg bg-code py-2 ps-3 pe-9 font-mono text-xs leading-relaxed text-foreground/85 ring-1 ring-foreground/8 ring-inset [tab-size:4]",
              // Code keeps its columns; anything else wraps, so an error message reads whole.
              showDiff || read ? "whitespace-pre" : "whitespace-pre-wrap wrap-break-word",
            )}
          >
            {showDiff ? <Diff text={item.diff!} /> : read ? <ReadOutput lines={read} file={item.call.subject} /> : tail ? bodyLines.slice(-TAIL_LINES).join("\n") : shown}
          </pre>
          <CopyButton text={showDiff ? item.diff! : read ? read.code : shown} className="absolute end-1.5 top-1.5 bg-code opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100" />
        </div>
        </>
      ) : null}
    </div>
  );
}, (a, b) => a.item === b.item && a.open === b.open);

/** A run of tool calls folds its finished steps into one line that says what they did ("Ran 3
 * commands, read 2 files"), so the answer stays in view; a click opens them. The step running now
 * and those after it always show, a failure among the folded ones is named, and one step alone
 * stays a row of its own. */
const MIN_FOLDED = 2;

const WorkGroup = memo(function WorkGroup({ id, items, unfolded, onUnfold, rows }: { id: string; items: Item<"tool">[]; unfolded: boolean; onUnfold: Disclosure["toggle"]; rows: Disclosure }) {
  const regionId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const folding = useRef(false);
  const firstRunning = items.findIndex((item) => item.status === "running");
  const foldable = firstRunning === -1 ? items.length : firstRunning;
  const canFold = foldable >= MIN_FOLDED;
  const failed = items.slice(0, foldable).filter((item) => item.status === "failed").length;
  const summary = useMemo(() => workSummary(items.slice(0, foldable).map((item) => item.call.name)), [items, foldable]);

  // Folding shrinks the list under the toggle: keep the toggle in view and under the keyboard.
  useEffect(() => {
    if (!folding.current || unfolded) return;
    folding.current = false;
    toggle.current?.scrollIntoView({ block: "nearest" });
    toggle.current?.focus({ preventScroll: true });
  }, [unfolded]);

  const row = (item: Item<"tool">) => toolRow(item, rows);
  return (
    <div className="-my-1 flex min-w-0 flex-col">
      {canFold ? (
        <button
          ref={toggle}
          type="button"
          aria-expanded={unfolded}
          aria-controls={regionId}
          onClick={() => {
            folding.current = unfolded;
            onUnfold(id);
          }}
          className={cn("flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px] text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", unfolded && "text-foreground")}
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <ChevronRightIcon className={cn("size-3.5 transition-[rotate] duration-150 motion-reduce:transition-none", unfolded && "rotate-90")} />
          </span>
          <span className="min-w-0 truncate">{summary}</span>
          {failed > 0 ? <span className="shrink-0 text-destructive-foreground">· {t("{count} failed", { count: failed })}</span> : null}
        </button>
      ) : null}
      {canFold ? (
        <div id={regionId} hidden={!unfolded} className="flex min-w-0 animate-reveal flex-col">
          {unfolded ? items.slice(0, foldable).map(row) : null}
        </div>
      ) : null}
      {items.slice(canFold ? foldable : 0).map(row)}
    </div>
  );
}, (a, b) => a.id === b.id && a.unfolded === b.unfolded && a.items.length === b.items.length && a.items.every((item, index) => item === b.items[index] && a.rows.isOpen(item.id, item.status === "failed") === b.rows.isOpen(item.id, item.status === "failed")));

/** What a finished turn did, in one line that names the files it changed (2 at most) and counts
 * the rest: "Edited Timeline.tsx, work.ts +1 · read 3 files, ran 2 commands · +14 −3". The line
 * wraps instead of cutting, so the files stay readable in a narrow window. The agent's words
 * between its steps fold in with them; a failed step stays out, open on its error. */
// Memoised on its steps one by one: the fold is rebuilt on every render of the timeline, a token
// of the reply below it included, and what it shows changes only with them.
const TurnFold = memo(function TurnFold({ id, steps, unfolded, onUnfold, rows, render }: { id: string; steps: FeedItem[]; unfolded: boolean; onUnfold: Disclosure["toggle"]; rows: Disclosure; render: (item: FeedItem) => ReactNode }) {
  const regionId = useId();
  const tools = steps.filter((item): item is Item<"tool"> => item.kind === "tool");
  const work = tools.filter((item) => !breaksWork(item));
  const helpers = tools.length - work.length;
  const said = steps.length - tools.length;
  const failed = work.filter((item) => item.status === "failed");
  // A failure stays in view only when the agent did not get past it: no later step of the same
  // tool went through. An empty grep the agent shrugged off folds away with the rest.
  const standing = failed.filter((item) => !work.slice(work.indexOf(item) + 1).some((later) => later.call.name === item.call.name && later.status === "ok"));
  // The turn ended on it: its error is what the reader needs, so it shows open.
  const endedOn = work.at(-1)?.status === "failed" ? work.at(-1) : undefined;
  const files = changedFiles(work);
  const rest = summary(work, { besidesEdits: files.length > 0 });
  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const item of work) {
      const text = item.diff ?? (looksLikeDiff(item.output) ? item.output : null);
      if (text === null) continue;
      const parsed = parseDiff(text);
      added += parsed.added;
      removed += parsed.removed;
    }
    return { added, removed };
  }, [work]);
  const parts = [
    rest,
    helpers > 0 ? t("{count} {count:sub-agent|sub-agents}", { count: helpers }) : "",
    work.length === 0 && said > 0 ? t("{count} {count:message|messages} from the agent", { count: said }) : "",
  ].filter((part) => part !== "");
  return (
    <div className="-my-1 flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={unfolded}
        aria-controls={regionId}
        onClick={() => onUnfold(id)}
        className="group/work flex min-h-7 w-full min-w-0 items-start gap-2 rounded-md px-1 py-1 text-left text-[13px] leading-5 text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          <ChevronRightIcon className={cn("size-3.5 transition-[rotate] duration-150 motion-reduce:transition-none", unfolded && "rotate-90")} />
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          {files.length > 0 ? (
            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1">
              <span>{t("Edited")}</span>
              {files.slice(0, 2).map((file, index) => (
                <span key={file} className="font-mono text-xs break-all text-foreground/85">
                  {file}
                  {index === 0 && files.length > 1 ? "," : ""}
                </span>
              ))}
              {files.length > 2 ? <span title={files.slice(2).join(", ")}>+{files.length - 2}</span> : null}
            </span>
          ) : null}
          {parts.map((part, index) => (
            <span key={index}>
              {files.length > 0 || index > 0 ? "· " : ""}
              {files.length > 0 || index > 0 ? part.charAt(0).toLocaleLowerCase() + part.slice(1) : part}
            </span>
          ))}
          {stats.added > 0 || stats.removed > 0 ? <DiffStats added={stats.added} removed={stats.removed} /> : null}
          {failed.length > 0 ? (
            <span className="inline-flex items-center gap-0.5 text-destructive-foreground">
              <XIcon className="size-3" aria-hidden />
              {t("{count} failed", { count: failed.length })}
            </span>
          ) : null}
        </span>
      </button>
      <div id={regionId} hidden={!unfolded} className="ms-3 flex animate-reveal min-w-0 flex-col gap-1 border-s border-foreground/8 ps-2">
        {unfolded ? steps.map(render) : null}
      </div>
      {!unfolded && standing.length > 0 ? <div className="flex min-w-0 flex-col">{standing.map((item) => toolRow(item, rows, item === endedOn))}</div> : null}
    </div>
  );
}, (a, b) => a.id === b.id && a.unfolded === b.unfolded && a.rows === b.rows && a.render === b.render && a.steps.length === b.steps.length && a.steps.every((item, index) => item === b.steps[index]));

/** A task the agent handed to a teammate's agent, shown as that agent: who it is, what it was
 * asked, its steps while it works on their computer, and its report as its own message. */
const TeammateRow = memo(function TeammateRow({ item }: { item: Item<"tool"> }) {
  // A teammate's lent agent (teammate), or another session of the team (ask_session, owner/repo).
  const session = item.call.name === "ask_session" ? String(item.call.args["session"] ?? "") : null;
  const person = session ? (session.split("/")[0] ?? t("A teammate")) : String(item.call.args["person"] ?? t("A teammate"));
  const task = String(item.call.args["task"] ?? item.call.args["request"] ?? "");
  const footer = item.output.match(/\n\n\[(.+?) · (.+?)\]\s*$/);
  const firstLive = item.live.split("\n")[0] ?? "";
  const agent = session ? `session · ${session.split("/").slice(1).join("/")}` : (footer?.[2] ?? (firstLive.startsWith(`${person}'s `) ? firstLive.slice(person.length + 3) : "agent"));
  const steps = item.live.split("\n").filter((line) => line.startsWith("· ")).map((line) => line.slice(2));
  const took = item.live.includes(" took it") || item.live.includes(" let it in");
  const report = footer ? item.output.slice(0, footer.index).trim() : item.output.trim();
  const status =
    item.status === "running"
      ? took
        ? session
          ? t("working in their repo")
          : t("working on their computer")
        : session
          ? t("waiting for {name} to let it in", { name: person })
          : t("waiting for {name} to take it", { name: person })
      : item.status === "failed"
        ? t("did not report back")
        : t("reported back");
  return (
    <div className="teammate-row flex min-w-0 items-start gap-2.5">
      <span className="relative mt-0.5 shrink-0">
        <Avatar name={person} className="size-7" />
        <span className="absolute -end-1.5 -bottom-1.5 rounded-md bg-background p-px">
          <Critter name={person} mood={item.status === "running" ? (took ? "working" : "idle") : item.status === "failed" ? "failed" : "done"} size={16} />
        </span>
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
          <span className="font-medium text-foreground">{t("{name}'s {agent}", { name: person, agent })}</span>
          <span className={cn("truncate text-muted-foreground", item.status === "running" && "activity-dots")}>{status}</span>
        </div>
        <p className="line-clamp-2 border-s-2 border-foreground/10 ps-2.5 text-xs leading-relaxed text-muted-foreground" title={task}>
          {task}
        </p>
        {item.status === "running" && steps.length > 0 ? (
          <ol className="flex flex-col gap-0.5 ps-2.5 font-mono text-2xs">
            {steps.slice(-3).map((line, index, list) => (
              <li key={`${steps.length}-${index}`} className={cn("truncate", index === list.length - 1 ? "text-foreground/75" : "text-muted-foreground")}>
                {line}
              </li>
            ))}
          </ol>
        ) : null}
        {item.status === "ok" && report ? (
          <div className="min-w-0 rounded-2xl rounded-tl-md bg-card px-3.5 py-2.5 ring-1 ring-foreground/8">
            <Markdown text={report} />
          </div>
        ) : null}
        {item.status === "failed" ? <p className="text-xs text-muted-foreground">{report.replace(/^Error:\s*/, "")}</p> : null}
      </div>
    </div>
  );
});

function Diff({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, index) => (
        <div
          key={index}
          className={cn(
            line.startsWith("+") && !line.startsWith("+++") && "bg-diff-addition/12 text-diff-addition-foreground",
            line.startsWith("-") && !line.startsWith("---") && "bg-diff-deletion/12 text-diff-deletion-foreground",
            line.startsWith("@@") && "text-info-foreground",
          )}
        >
          {line || " "}
        </div>
      ))}
    </>
  );
}

const NoticeRow = memo(function NoticeRow({ item }: { item: Item<"notice"> }) {
  const tone = item.tone;
  const text = item.code === "cut" ? t("The agent stopped before it finished this answer.") : heard(item.text);
  const Icon = tone === "danger" ? AlertTriangleIcon : tone === "warn" ? AlertTriangleIcon : tone === "ok" ? CheckIcon : InfoIcon;
  const long = text.includes("\n");
  return (
    <div
      className={cn(
        "flex items-start gap-2 text-xs",
        tone === "danger" && "text-destructive-foreground",
        tone === "warn" && "text-warning-foreground",
        tone === "ok" && "text-success-foreground",
        (tone === "dim" || tone === "accent") && "text-muted-foreground",
        long && "rounded-xl border bg-card px-3 py-2",
      )}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" />
      <span className={cn("min-w-0 whitespace-pre-wrap wrap-break-word", long && "font-mono text-foreground/85")}>{text}</span>
    </div>
  );
});

/** Files the host put back: which ones, and which stayed as they are. */
const RestoredRow = memo(function RestoredRow({ item }: { item: Item<"notice"> }) {
  const { restored, left } = restoredFiles(item.text);
  return (
    <div className="flex items-start gap-2 text-xs text-muted-foreground">
      <FileClockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-break-word">
        {restored.length > 0 ? <span className="block">{t("Files put back: {files}", { files: restored.join(", ") })}</span> : null}
        {left.length > 0 ? <span className="block text-warning-foreground">{t("Left as they are, changed since: {files}", { files: left.join(", ") })}</span> : null}
      </span>
    </div>
  );
});

/** How many tokens a compaction summarized, from its note ("120k tokens" live, "120000 tokens" in history). */
export function compactedTokens(text: string): string | null {
  const found = /(\d[\d.,]*)(k|m)?\s*tokens/i.exec(text);
  if (!found) return null;
  if (found[2]) return `${found[1]}${found[2].toLowerCase()}`;
  const count = Number(found[1]!.replace(/[,.]/g, ""));
  if (!Number.isFinite(count)) return null;
  return count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}m` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
}

/** A compaction is the room's bookkeeping, not part of anyone's answer: a quiet divider where it happened. */
const CompactionRow = memo(function CompactionRow({ item }: { item: Item<"notice"> }) {
  const tokens = compactedTokens(item.text);
  return (
    <div role="separator" aria-label={t("Context compacted")} className="flex animate-fade-in items-center gap-3 py-1 text-2xs text-muted-foreground">
      <span className="h-px flex-1 bg-linear-to-r from-transparent to-foreground/10" />
      <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-foreground/[0.04] px-2.5 py-1 ring-1 ring-foreground/8 ring-inset">
        <FoldVerticalIcon className="size-3" />
        <span>{tokens ? t("Context compacted · {tokens} tokens summarized", { tokens }) : t("Context compacted")}</span>
      </span>
      <span className="h-px flex-1 bg-linear-to-l from-transparent to-foreground/10" />
    </div>
  );
});

const CardRow = memo(function CardRow({ title, text, anchor }: { title: string; text: string; anchor: string }) {
  return (
    <div className="rounded-2xl border bg-card px-4 py-3">
      <p className="mb-2 text-xs font-medium text-muted-foreground">{title}</p>
      <div data-anchor={anchor}>
        <Markdown text={text} />
      </div>
    </div>
  );
});

function isTeammate(item: FeedItem): boolean {
  return item.kind === "tool" && (item.call.name === "teammate" || item.call.name === "ask_session" || item.call.name === "agent");
}

/** Calls that stand on their own line instead of folding into a block of work: someone else's
 * agent, a sub-agent, the agent's question to a person, or tasks it added for the team. */
function breaksWork(item: FeedItem): boolean {
  return isTeammate(item) || (item.kind === "tool" && (item.call.name === "ask_user" || item.call.name === CREATE_TASKS || item.call.name === ATTACH_FILES || item.call.name === SEND_FILE));
}

/** A sub-agent on this computer: its critter, what it was asked, its steps while it works, and
 * its report folded under a line (the agent reads the report; people open it when they want). */
const SubAgentRow = memo(function SubAgentRow({ item }: { item: Item<"tool"> }) {
  const [open, setOpen] = useState(false);
  const name = String(item.call.args["agent"] ?? "sub-agent");
  const task = String(item.call.args["task"] ?? "");
  const footer = item.output.match(/\n\n\[[^\]]*? · (\w+) model · (\d+) tool calls · (\d+) tokens\]\s*$/);
  const firstLive = item.live.split("\n")[0] ?? "";
  const model = footer?.[1] ?? firstLive.match(/on the (\w+) model/)?.[1] ?? null;
  const steps = item.live.split("\n").filter((line) => line.startsWith("· ")).map((line) => line.slice(2));
  const report = footer ? item.output.slice(0, footer.index).trim() : item.output.trim();
  const calls = footer ? Number(footer[2]) : steps.length;
  const tokens = footer ? Number(footer[3]) : 0;
  // The call is over, the work is not: its report comes later as a message of its own.
  const away = footer === null && /^\[ag_\d+ works in the background/.test(item.output);
  const mood = item.status === "running" ? "working" : item.status === "failed" ? "failed" : away ? "idle" : "done";
  return (
    <div className="teammate-row flex min-w-0 items-start gap-2.5">
      <span className="mt-0.5 shrink-0">
        <Critter name={name} mood={mood} size={26} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
          <span className="font-mono font-medium text-foreground">{name}</span>
          <span className="rounded-full bg-foreground/[0.06] px-1.5 text-3xs text-muted-foreground">{model ? t("sub-agent · {model} model", { model }) : t("sub-agent")}</span>
          <span className={cn("truncate text-muted-foreground", item.status === "running" && "activity-dots")}>
            {item.status === "running"
              ? t("working")
              : item.status === "failed"
                ? t("did not finish")
                : away
                  ? t("in the background")
                  : `${t("done · {count} {count:step|steps}", { count: calls })}${tokens ? ` · ${t("{tokens} tokens", { tokens: tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens })}` : ""}`}
          </span>
        </div>
        <p className="line-clamp-2 border-s-2 border-foreground/10 ps-2.5 text-xs leading-relaxed text-muted-foreground" title={task}>
          {task}
        </p>
        {item.status === "running" && steps.length > 0 ? (
          <ol className="flex flex-col gap-0.5 ps-2.5 font-mono text-2xs">
            {steps.slice(-3).map((line, index, list) => (
              <li key={`${steps.length}-${index}`} className={cn("truncate", index === list.length - 1 ? "text-foreground/75" : "text-muted-foreground")}>
                {line}
              </li>
            ))}
          </ol>
        ) : null}
        {item.status === "ok" && report ? (
          <>
            <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex w-fit items-center gap-1 ps-2.5 text-2xs text-muted-foreground transition hover:text-foreground">
              <ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} />
              {open ? t("Hide its report") : t("Its report")}
            </button>
            {open ? (
              <div className="min-w-0 rounded-2xl rounded-tl-md bg-card px-3.5 py-2.5 ring-1 ring-foreground/8">
                <Markdown text={report} />
              </div>
            ) : null}
          </>
        ) : null}
        {item.status === "failed" ? <p className="ps-2.5 text-xs text-muted-foreground">{report.replace(/^Error:\s*/, "")}</p> : null}
      </div>
    </div>
  );
});

/** A reply as it is written: revealed at an even pace instead of in the bursts it arrives in. */
function ReplyText({ id, text, streaming }: { id: string; text: string; streaming: boolean }) {
  const { shown, revealing } = useSmoothText(text, streaming);
  return <Markdown text={shown} streaming={streaming || revealing} className="px-1" docId={id} />;
}

function DocReply({ text, streaming, onOpen }: { text: string; streaming: boolean; onOpen: () => void }) {
  const { shown, revealing } = useSmoothText(text, streaming);
  return <DocCard title={docTitle(text)} meta={streaming ? t("writing…") : t("{count} lines", { count: String(lineCount(text)) })} preview={shown} writing={streaming || revealing} onOpen={onOpen} />;
}

function row(item: FeedItem, meId: string | null, rows: Disclosure, branching: Branching | null, extras: MessageExtras | null): ReactNode {
  switch (item.kind) {
    case "banner":
      return null;
    case "user":
      return <UserRow key={item.id} item={item} mine={item.participantId === meId} branching={branching} extras={extras} />;
    case "assistant": {
      if (item.text.trim() === "") return null;
      // A reply that reads as a document lives in the canvas; the chat keeps a card of it.
      if (extras && isDocument(item.text)) {
        return <DocReply key={item.id} text={item.text} streaming={item.streaming} onOpen={() => extras.openDoc(item.id)} />;
      }
      return (
        <div key={item.id} data-anchor={item.id}>
          <ReplyText id={item.id} text={item.text} streaming={item.streaming} />
        </div>
      );
    }
    case "tool":
      if (item.call.name === "agent") return <SubAgentRow key={item.id} item={item} />;
      if (item.call.name === "ask_user") return <ToolRow key={item.id} item={item} open={rows.isOpen(item.id)} onToggle={rows.toggle} />;
      if (item.call.name === CREATE_TASKS || item.call.name === ATTACH_FILES) {
        const added = item.status === "running" ? [] : addedTasks(item.output);
        return (
          <div key={item.id} className="flex flex-col gap-1.5">
            <ToolRow item={item} open={rows.isOpen(item.id)} onToggle={rows.toggle} />
            {added.length > 0 ? <AddedTaskList tasks={added} /> : null}
          </div>
        );
      }
      if (item.call.name === SEND_FILE) {
        const [sent] = item.status === "ok" ? namedFiles(item.output) : [];
        return (
          <div key={item.id} className="flex flex-col gap-1.5">
            <ToolRow item={item} open={rows.isOpen(item.id)} onToggle={rows.toggle} />
            {sent !== undefined ? <SentFile file={sent} /> : null}
          </div>
        );
      }
      return <TeammateRow key={item.id} item={item} />;
    case "chat":
      return <ChatRow key={item.id} item={item} onReply={extras?.reply ?? null} names={extras?.names} />;
    case "notice":
      if (extras?.hidden.has(item.id)) return null;
      return item.code === "restored" ? <RestoredRow key={item.id} item={item} /> : item.code === "compacted" ? <CompactionRow key={item.id} item={item} /> : <NoticeRow key={item.id} item={item} />;
    case "briefing":
      return <CardRow key={item.id} anchor={item.id} title={item.update ? t("Briefing from {name} (update)", { name: item.from }) : t("Briefing from {name}", { name: item.from })} text={item.text} />;
    case "shown":
      return <CardRow key={item.id} anchor={item.id} title={`/${item.command} · ${item.title}`} text={item.text} />;
  }
}

/** Where a session brought over from another agent starts: where it came from, how old the copy
 * is, what of it did not come over, and which agent takes it from here. */
function ImportedDivider({ from, agent }: { from: Imported; agent: string | null }) {
  const copied = from.copiedAt === null ? null : new Date(from.copiedAt);
  const facts = [
    copied !== null && !Number.isNaN(copied.getTime()) ? t("a copy as of {date}", { date: new Intl.DateTimeFormat(lang(), { dateStyle: "medium", timeStyle: "short" }).format(copied) }) : "",
    from.leftOut > 0 ? t("{count} earlier {count:exchange|exchanges} left out", { count: from.leftOut }) : "",
    agent ? t("Continues with {agent}", { agent }) : "",
  ].filter((fact) => fact !== "");
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground" role="separator" aria-label={[t("History from {agent}", { agent: from.agent }), ...facts].join(" · ")}>
      <span className="h-px min-w-4 flex-1 bg-foreground/8" />
      <span className="flex min-w-0 flex-wrap justify-center gap-x-1.5 text-center">
        <span className="font-medium text-foreground/80">{t("History from {agent}", { agent: from.agent })}</span>
        {facts.map((fact) => (
          <span key={fact}>· {fact}</span>
        ))}
      </span>
      <span className="h-px min-w-4 flex-1 bg-foreground/8" />
    </div>
  );
}

interface TimelineProps {
  items: FeedItem[];
  meId: string | null;
  activity: Current | null;
  branching?: Branching | null;
  extras?: MessageExtras | null;
  /** The agent the room runs now: an imported session's history says it takes over from here. */
  agent?: string | null;
  /** A timeline nobody looks at (another session is on screen) is left as it was until it is shown again. */
  paused?: boolean;
}

export const Timeline = memo(TimelineView, (prev, next) => next.paused === true || (prev.paused !== true && prev.items === next.items && prev.meId === next.meId && prev.activity === next.activity && prev.branching === next.branching && prev.extras === next.extras && prev.agent === next.agent));

/** What the agent did for a prompt: its words and its calls. People's messages and the room's
 * notices in between are not its work and keep their place. */
function isAgentWork(item: FeedItem): boolean {
  // A question to a person and a teammate's agent involve people: they keep their place.
  if (item.kind === "tool") return item.call.name === "agent" || !breaksWork(item);
  return item.kind === "assistant" && item.text.trim() !== "";
}

/** Work that is still going: a turn holding it is never folded, so live steps stay in view even
 * when a new prompt (a steer, a teammate's) has already come in after it. */
function isLive(item: FeedItem): boolean {
  return (item.kind === "tool" && item.status === "running") || (item.kind === "assistant" && item.streaming);
}

function TimelineView({ items, meId, activity, branching = null, extras = null, agent = null }: TimelineProps) {
  const tools = useDisclosure();
  const groups = useDisclosure();
  // Only a long feed is worth the bookkeeping of skipping rows that are out of view.
  const long = items.length > 40;
  const wrap = (key: string, node: ReactNode) => <div key={key} className={long ? "tl-row" : undefined}>{node}</div>;
  // Inside a folded turn a failure waits for a click: the line above already counts it.
  const render = useCallback((item: FeedItem, failOpen = true) => (item.kind === "tool" && !breaksWork(item) ? toolRow(item, tools, failOpen) : row(item, meId, tools, branching, extras)), [meId, tools, branching, extras]);
  const folded = useCallback((item: FeedItem) => <div key={item.id}>{render(item, false)}</div>, [render]);
  // A turn shown open: consecutive tool calls read as one block of work, tight together.
  const openRows = (list: FeedItem[]): ReactNode[] => {
    const made: ReactNode[] = [];
    let block: Item<"tool">[] = [];
    const close = () => {
      const first = block[0];
      if (first !== undefined) made.push(wrap(`work:${first.id}`, <WorkGroup id={first.id} items={block} unfolded={groups.isOpen(first.id)} onUnfold={groups.toggle} rows={tools} />));
      block = [];
    };
    for (const item of list) {
      if (item.kind === "tool" && !breaksWork(item)) {
        block.push(item);
        continue;
      }
      close();
      const node = row(item, meId, tools, branching, extras);
      if (node !== null) made.push(wrap(`row:${item.id}`, node));
    }
    close();
    return made;
  };
  // Every turn but the last folds into one line once the next prompt is sent; the last one, running
  // or just finished, shows its steps.
  let lastPrompt = -1;
  items.forEach((item, index) => {
    if (item.kind === "user") lastPrompt = index;
  });
  const rows: ReactNode[] = [];
  // The turn being folded: its prompt, its work so far, the place its line goes, and the place of
  // its latest words, so what the room did after the answer stays below it.
  let turn: { id: string; work: FeedItem[]; at: number; said: number } | null = null;
  const closeTurn = () => {
    if (turn === null) return;
    const { id, work, at, said } = turn;
    turn = null;
    if (work.some(isLive)) {
      rows[at] = openRows(work);
      return;
    }
    const last = work.at(-1);
    // The agent's answer at the end of the turn stays in view; everything before it folds.
    const reply = last?.kind === "assistant" ? last : null;
    const steps = reply ? work.slice(0, -1) : work;
    const lone = steps.length === 1 && steps[0]!.kind === "tool" ? steps[0]! : null;
    if (steps.length === 0) rows[at] = null;
    else if (lone !== null) rows[at] = wrap(`step:${lone.id}`, render(lone));
    else rows[at] = wrap(`turn:${id}`, <TurnFold id={`turn:${id}`} steps={steps} unfolded={groups.isOpen(`turn:${id}`)} onUnfold={groups.toggle} rows={tools} render={folded} />);
    if (reply) {
      const made = row(reply, meId, tools, branching, extras);
      if (made !== null) rows[said] = wrap(`row:${reply.id}`, made);
    }
  };
  // In the open turn, consecutive tool calls read as one block of work, tight together.
  let run: Item<"tool">[] = [];
  const flush = () => {
    const first = run[0];
    if (first !== undefined) rows.push(wrap(`work:${first.id}`, <WorkGroup id={first.id} items={run} unfolded={groups.isOpen(first.id)} onUnfold={groups.toggle} rows={tools} />));
    run = [];
  };
  items.forEach((original, index) => {
    let item = original.kind === "tool" ? asPluralTool(original) : original;
    if (item.kind === "tool" && isNoise(item.call)) return;
    if (item.kind === "user") {
      flush();
      closeTurn();
      const imported = importedFrom(item.text);
      if (imported !== null) {
        rows.push(<ImportedDivider key={`from:${item.id}`} from={imported} agent={agent} />);
        item = { ...item, text: imported.text, full: item.full ? (importedFrom(item.full)?.text ?? item.full) : null };
      }
      const made = row(item, meId, tools, branching, extras);
      if (made !== null) rows.push(wrap(`row:${item.id}`, made));
      if (index < lastPrompt) {
        turn = { id: item.id, work: [], at: rows.length, said: rows.length };
        rows.push(null);
      }
      return;
    }
    if (turn !== null) {
      if (isAgentWork(item)) {
        turn.work.push(item);
        if (item.kind === "assistant") turn.said = rows.push(null) - 1;
      } else {
        const made = row(item, meId, tools, branching, extras);
        if (made !== null) rows.push(wrap(`row:${item.id}`, made));
      }
      return;
    }
    if (item.kind === "tool" && !breaksWork(item)) {
      run.push(item);
      return;
    }
    // Empty answers between tool calls do not break the block.
    if (item.kind === "assistant" && item.text.trim() === "") return;
    flush();
    const made = row(item, meId, tools, branching, extras);
    if (made !== null) rows.push(wrap(`row:${item.id}`, made));
  });
  flush();
  closeTurn();
  return (
    <OpenDoc value={extras?.openDoc ?? null}>
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-(--workspace-gutter) pt-5 pb-6">
        {rows}
        <Activity activity={activity} />
      </div>
    </OpenDoc>
  );
}
