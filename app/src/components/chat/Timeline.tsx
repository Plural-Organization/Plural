// The session's feed laid out like T3 Code's timeline (https://github.com/pingdotgg/t3code, MIT
// License): the host's own turns right-aligned in a bubble, the agent's answers as open prose,
// tool calls as compact work rows, and the room's people with their names.
import { segments, type Activity as Current, type FeedItem } from "@plural/client";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronRightIcon,
  FileDiffIcon,
  FileTextIcon,
  GlobeIcon,
  InfoIcon,
  SearchIcon,
  MessageSquareIcon,
  SquareTerminalIcon,
  CircleHelpIcon,
  WrenchIcon,
  XIcon,
  PanelRightOpenIcon,
} from "lucide-react";
import { memo, use, useCallback, useMemo, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Spinner } from "../ui/spinner";
import { Markdown } from "./Markdown";
import { DocCard, OpenDoc } from "./DocCard";
import { docTitle, isDocument, lineCount, toolDoc } from "~/lib/canvas";
import { CONTEXT_TOOLS, toolKind, workSummary } from "~/lib/work";
import { DiffStats, DiffView, looksLikeDiff, parseDiff } from "./DiffView";
import { Critter } from "../details/Crew";
import { Activity } from "./Activity";
import { PromptActions, type BranchAction, type VersionStep } from "./PromptActions";
import { MessageFiles, shownPictures, type FileRef } from "./MessageFiles";
import { PromptEditor, type EditDraft } from "./PromptEditor";
import { t } from "~/i18n";

/** The host's branching of the session from a prompt; null for people who cannot branch it. */
export interface Branching {
  onBranch: BranchAction;
  /** The prompt a branch is being made from now, and how. */
  pending: { promptId: string; retry: boolean } | null;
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
  /** Opens a document of the session in the canvas beside the chat. */
  openDoc: (id: string) => void;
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

export function Avatar({ name, className }: { name: string; className?: string }) {
  return <span className={cn("inline-block size-5 shrink-0 rounded-full shadow-[inset_0_1px_1px_rgb(255_255_255/45%),0_1px_2px_rgb(0_0_0/30%)]", className)} style={orbFor(name)} title={name} aria-hidden />;
}

const UserRow = memo(function UserRow({ item, mine, branching, extras }: { item: Item<"user">; mine: boolean; branching: Branching | null; extras: MessageExtras | null }) {
  // A host before 0.3.0 names the files but not their ids: they show as cards.
  const files = extras?.filesOf(item.id) ?? (item.files ?? []).map((name, index): FileRef => ({ id: `${item.id}:${index}`, name, size: null, image: false, url: null, missing: false }));
  const fetch = extras?.fetch ?? (() => undefined);
  const editing = mine && item.via == null ? (extras?.editing ?? null) : null;
  const pending = editing?.pending?.promptId === item.id ? editing.pending : null;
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
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Avatar name={item.name} />
          <span className="font-medium text-foreground/80">{item.name}</span>
          {item.role !== "host" ? <span className="text-guest-foreground">guest</span> : null}
          {item.viaProposal ? <span>· approved by the host</span> : null}
          {item.viaInbox ? <span>· from the host's inbox</span> : null}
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
        >
          {item.via ? <span className="me-1 font-mono text-xs text-muted-foreground">/{item.via}</span> : null}
          {shownText.trim() === "" ? null : <MessageText text={shownText} anchor={item.id} />}
        </div>
      ) : null}
      {pending ? (
        <p className="-mb-2 flex h-6 items-center gap-1.5 pe-1 text-2xs text-muted-foreground" role="status">
          <Spinner size="xs" />
          {t("Starting a new version…")}
        </p>
      ) : branching !== null || editing !== null || (versions !== null && versions.total > 1) ? (
        <PromptActions
          promptId={item.id}
          text={text}
          mine={mine}
          busy={branching?.pending?.promptId === item.id ? (branching.pending.retry ? "retry" : "branch") : null}
          locked={(branching?.pending ?? null) !== null || (editing?.pending ?? null) !== null || editing?.online === false}
          onBranch={branching?.onBranch ?? null}
          onEdit={editing !== null ? () => editing.onStart(item.id) : null}
          versions={versions}
        />
      ) : null}
    </div>
  );
});

// A message's own text, with the parts it quotes set apart. `anchor` names it for the selections people share: the
// same words, in the same order, as on every other screen of the room.
function MessageText({ text, anchor }: { text: string; anchor: string }) {
  return (
    <span className="block" data-anchor={anchor}>
      {segments(text).map((segment, index) =>
        segment.quote ? (
          <blockquote key={index} className="my-1 border-s-2 border-foreground/25 ps-2.5 text-muted-foreground">
            {segment.text}
          </blockquote>
        ) : (
          <span key={index} className="block">
            {segment.text}
          </span>
        ),
      )}
    </span>
  );
}

const ChatRow = memo(function ChatRow({ item }: { item: Item<"chat"> }) {
  return (
    <div className={cn("flex items-start gap-1.5", item.mine && "flex-row-reverse")}>
      <Avatar name={item.name} />
      <div className={cn("flex min-w-0 max-w-[75%] flex-col items-start gap-1.5", item.mine && "items-end")}>
        <div className="flex min-h-5 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">{item.mine ? "You" : item.name}</span>
          {item.toName ? <span>to {item.toName}</span> : null}
          {item.agentSees ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground" title="The agent reads this before its next run">
              <MessageSquareIcon className="size-3" /> the agent reads it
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
          <MessageText text={item.text} anchor={item.id} />
        </div>
      </div>
    </div>
  );
});

// Each page in a context tool's answer starts "## <icon> <title> · page <id> · <scope>".
const PAGE_HEADING = /^## (.+?) · page (ctx_[A-Za-z0-9]+) · (organization|channel)$/gm;

/** The organization's pages a context tool's answer named, once each. */
export function reliedOn(output: string): { id: string; title: string; scope: string }[] {
  const pages = new Map<string, { id: string; title: string; scope: string }>();
  for (const match of output.matchAll(PAGE_HEADING)) pages.set(match[2]!, { id: match[2]!, title: match[1]!, scope: match[3]! });
  return [...pages.values()];
}

// Whole tool names only (see `toolKind`), so a tool named "unread_count" is not a file read.
const ICONS = { context: BookOpenIcon, terminal: SquareTerminalIcon, ask: CircleHelpIcon, edit: FileDiffIcon, search: SearchIcon, read: FileTextIcon, web: GlobeIcon, other: WrenchIcon };

function toolIcon(name: string) {
  return ICONS[toolKind(name)];
}

/** Which tool rows are open and which work groups are unfolded, kept above the groups so a group
 * that splits or regroups while the agent works does not snap its rows shut. */
interface Disclosure {
  isOpen: (id: string) => boolean;
  toggle: (id: string) => void;
}

function useDisclosure(): Disclosure {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = useCallback((id: string) => open[id] === true, [open]);
  const toggle = useCallback((id: string) => setOpen((current) => ({ ...current, [id]: !current[id] })), []);
  return { isOpen, toggle };
}

const ToolRow = memo(function ToolRow({ item, open, onToggle }: { item: Item<"tool">; open: boolean; onToggle: () => void }) {
  const Icon = toolIcon(item.call.name);
  const body = item.status === "running" ? item.live : item.diff ?? item.output;
  // An edit's change, whether the host sent it as a diff or the tool wrote one as its output.
  const diffText = item.status === "running" ? null : (item.diff ?? (looksLikeDiff(item.output) ? item.output : null));
  const stats = useMemo(() => (diffText ? parseDiff(diffText) : null), [diffText]);
  // The agent's few words on a command stand in for it; the command itself opens with the output.
  const said = typeof item.call.args.description === "string" ? item.call.args.description.trim() : "";
  const shown = said !== "" ? `$ ${item.call.subject}${body.trim() !== "" ? `\n\n${body}` : ""}` : body;
  const canOpen = shown.trim() !== "";
  const failed = item.status === "failed";
  const running = item.status === "running";
  const showDiff = item.diff !== null && !running;
  const openDoc = use(OpenDoc);
  const asDoc = openDoc !== null && toolDoc(item) !== null;
  const pages = useMemo(() => (CONTEXT_TOOLS.test(item.call.name) && item.status === "ok" ? reliedOn(item.output) : []), [item.call.name, item.status, item.output]);
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-0.5">
      <button
        type="button"
        disabled={!canOpen}
        aria-expanded={canOpen ? open : undefined}
        onClick={onToggle}
        className={cn(
          "group/work flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px] text-muted-foreground outline-none transition-colors duration-150",
          "enabled:hover:bg-foreground/4 enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          open && "text-foreground",
        )}
        title={failed ? "This call failed" : undefined}
      >
        <span className={cn("flex size-4 shrink-0 items-center justify-center", failed ? "text-tool-error-icon" : running ? "text-foreground" : "text-muted-foreground")}>
          {running ? <Spinner size="sm" /> : failed ? <XIcon className="size-3.5" /> : <Icon className="size-3.5" />}
        </span>
        <span hidden={said !== ""} className={cn("shrink-0 font-medium", running && "live-tool-shine text-foreground", failed && "text-destructive-foreground")}>
          {said !== "" ? null : item.call.name === "ask_user" ? (running ? "Asking" : "Asked") : item.call.name === "context_search" ? t("Searched the team's pages") : item.call.name === "context_read" ? t("Read a team page") : item.call.name}
        </span>
        {said !== "" ? <span className={cn("min-w-0 truncate", running && "live-tool-shine text-foreground", failed && "text-destructive-foreground")}>{said}</span> : <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{item.call.subject}</span>}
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
      {open && canOpen && diffText ? (
        <DiffView text={diffText} fallbackPath={item.call.subject} />
      ) : open && canOpen ? (
        <pre
          className={cn(
            "ms-7 mt-1 mb-2 max-h-80 overflow-auto rounded-lg bg-code px-3 py-2 font-mono text-xs leading-relaxed text-foreground/85 ring-1 ring-foreground/8 ring-inset",
            // A diff keeps its columns; anything else wraps, so an error message reads whole.
            showDiff ? "whitespace-pre" : "whitespace-pre-wrap wrap-break-word",
          )}
        >
          {showDiff ? <Diff text={item.diff!} /> : shown}
        </pre>
      ) : null}
    </div>
  );
}, (a, b) => a.item === b.item && a.open === b.open);

/** A run of tool calls folds its finished steps into one line that says what they did ("Ran 3
 * commands, read 2 files"), so the answer stays in view; a click opens them. The step running now
 * and those after it always show, a failure among the folded ones is named, and one step alone
 * stays a row of its own. */
const MIN_FOLDED = 2;

const WorkGroup = memo(function WorkGroup({ items, unfolded, onUnfold, rows }: { items: Item<"tool">[]; unfolded: boolean; onUnfold: () => void; rows: Disclosure }) {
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

  const row = (item: Item<"tool">) => <ToolRow key={item.id} item={item} open={rows.isOpen(item.id)} onToggle={() => rows.toggle(item.id)} />;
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
            onUnfold();
          }}
          className={cn("flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px] text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", unfolded && "text-foreground")}
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <ChevronRightIcon className={cn("size-3.5 transition-[rotate] duration-150 motion-reduce:transition-none", unfolded && "rotate-90")} />
          </span>
          <span className="min-w-0 truncate">{summary}</span>
          {failed > 0 ? <span className="shrink-0 text-destructive-foreground">· {failed} failed</span> : null}
        </button>
      ) : null}
      {canFold ? (
        <div id={regionId} hidden={!unfolded} className="flex min-w-0 flex-col">
          {unfolded ? items.slice(0, foldable).map(row) : null}
        </div>
      ) : null}
      {items.slice(canFold ? foldable : 0).map(row)}
    </div>
  );
}, (a, b) => a.unfolded === b.unfolded && a.items.length === b.items.length && a.items.every((item, index) => item === b.items[index] && a.rows.isOpen(item.id) === b.rows.isOpen(item.id)));

/** A task the agent handed to a teammate's agent, shown as that agent: who it is, what it was
 * asked, its steps while it works on their computer, and its report as its own message. */
const TeammateRow = memo(function TeammateRow({ item }: { item: Item<"tool"> }) {
  // A teammate's lent agent (teammate), or another session of the team (ask_session, owner/repo).
  const session = item.call.name === "ask_session" ? String(item.call.args["session"] ?? "") : null;
  const person = session ? (session.split("/")[0] ?? "A teammate") : String(item.call.args["person"] ?? "A teammate");
  const task = String(item.call.args["task"] ?? item.call.args["request"] ?? "");
  const footer = item.output.match(/\n\n\[(.+?) · (.+?)\]\s*$/);
  const firstLive = item.live.split("\n")[0] ?? "";
  const agent = session ? `session · ${session.split("/").slice(1).join("/")}` : (footer?.[2] ?? (firstLive.startsWith(`${person}'s `) ? firstLive.slice(person.length + 3) : "agent"));
  const steps = item.live.split("\n").filter((line) => line.startsWith("· ")).map((line) => line.slice(2));
  const took = item.live.includes(" took it") || item.live.includes(" let it in");
  const report = footer ? item.output.slice(0, footer.index).trim() : item.output.trim();
  const status =
    item.status === "running" ? (took ? (session ? "working in their repo" : "working on their computer") : session ? `waiting for ${person} to let it in` : `waiting for ${person} to take it`) : item.status === "failed" ? "did not report back" : "reported back";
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
          <span className="font-medium text-foreground">{person}'s {agent}</span>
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
  const Icon = tone === "danger" ? AlertTriangleIcon : tone === "warn" ? AlertTriangleIcon : tone === "ok" ? CheckIcon : InfoIcon;
  const long = item.text.includes("\n");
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
      <span className={cn("min-w-0 whitespace-pre-wrap wrap-break-word", long && "font-mono text-foreground/85")}>{item.text}</span>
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
 * agent, a sub-agent, or the agent's question to a person. */
function breaksWork(item: FeedItem): boolean {
  return isTeammate(item) || (item.kind === "tool" && item.call.name === "ask_user");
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
  const mood = item.status === "running" ? "working" : item.status === "failed" ? "failed" : "done";
  return (
    <div className="teammate-row flex min-w-0 items-start gap-2.5">
      <span className="mt-0.5 shrink-0">
        <Critter name={name} mood={mood} size={26} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
          <span className="font-mono font-medium text-foreground">{name}</span>
          <span className="rounded-full bg-foreground/[0.06] px-1.5 text-3xs text-muted-foreground">sub-agent{model ? ` · ${model} model` : ""}</span>
          <span className={cn("truncate text-muted-foreground", item.status === "running" && "activity-dots")}>
            {item.status === "running" ? "working" : item.status === "failed" ? "did not finish" : `done · ${calls} steps${tokens ? ` · ${tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens` : ""}`}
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
              {open ? "Hide its report" : "Its report"}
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
        return <DocCard key={item.id} title={docTitle(item.text)} meta={item.streaming ? t("writing…") : t("{count} lines", { count: String(lineCount(item.text)) })} preview={item.text} onOpen={() => extras.openDoc(item.id)} />;
      }
      return (
        <div key={item.id} data-anchor={item.id}>
          <Markdown text={item.text} streaming={item.streaming} className="px-1" docId={item.id} />
        </div>
      );
    }
    case "tool":
      if (item.call.name === "agent") return <SubAgentRow key={item.id} item={item} />;
      if (item.call.name === "ask_user") return <ToolRow key={item.id} item={item} open={rows.isOpen(item.id)} onToggle={() => rows.toggle(item.id)} />;
      return <TeammateRow key={item.id} item={item} />;
    case "chat":
      return <ChatRow key={item.id} item={item} />;
    case "notice":
      return extras?.hidden.has(item.id) ? null : <NoticeRow key={item.id} item={item} />;
    case "briefing":
      return <CardRow key={item.id} anchor={item.id} title={`Briefing from ${item.from}${item.update ? " (update)" : ""}`} text={item.text} />;
    case "shown":
      return <CardRow key={item.id} anchor={item.id} title={`/${item.command} · ${item.title}`} text={item.text} />;
  }
}

interface TimelineProps {
  items: FeedItem[];
  meId: string | null;
  activity: Current | null;
  branching?: Branching | null;
  extras?: MessageExtras | null;
  /** A timeline nobody looks at (another session is on screen) is left as it was until it is shown again. */
  paused?: boolean;
}

export const Timeline = memo(TimelineView, (prev, next) => next.paused === true || (prev.paused !== true && prev.items === next.items && prev.meId === next.meId && prev.activity === next.activity && prev.branching === next.branching && prev.extras === next.extras));

function TimelineView({ items, meId, activity, branching = null, extras = null }: TimelineProps) {
  const tools = useDisclosure();
  const groups = useDisclosure();
  // Only a long feed is worth the bookkeeping of skipping rows that are out of view.
  const long = items.length > 40;
  // Consecutive tool calls read as one block of work, tight together, not one row per turn.
  const rows: ReactNode[] = [];
  let run: Item<"tool">[] = [];
  const flush = () => {
    const first = run[0];
    if (first !== undefined) rows.push(<div key={`work:${first.id}`} className={long ? "tl-row" : undefined}><WorkGroup items={run} unfolded={groups.isOpen(first.id)} onUnfold={() => groups.toggle(first.id)} rows={tools} /></div>);
    run = [];
  };
  for (const item of items) {
    if (item.kind === "tool" && !breaksWork(item)) {
      run.push(item);
      continue;
    }
    // Empty answers between tool calls do not break the block.
    if (item.kind === "assistant" && item.text.trim() === "") continue;
    flush();
    const made = row(item, meId, tools, branching, extras);
    if (made !== null) rows.push(<div key={`row:${item.id}`} className={long ? "tl-row" : undefined}>{made}</div>);
  }
  flush();
  return (
    <OpenDoc value={extras?.openDoc ?? null}>
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-(--workspace-gutter) pt-5 pb-6">
        {rows}
        <Activity activity={activity} />
      </div>
    </OpenDoc>
  );
}
