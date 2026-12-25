// Every session at a glance: what each agent does, and what waits for this person, answerable
// from the card. Data comes from state/mission.ts.
import { callText, displayName, type JoinRequestView, type Participant, type QuestionView, type SharedRoom } from "@plural/client";
import { CircleHelpIcon, DoorOpenIcon, FolderIcon, FolderPlusIcon, LinkIcon, MessageSquareIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PersonAvatar } from "./hub/people";
import { OrgFace } from "./OrgRail";
import { useHomes } from "~/state/roomHomes";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { warningsOf } from "~/lib/approvals";
import { askedFile } from "~/lib/files";
import { askedFiles, askedHandover, askedTasks } from "~/lib/taskCalls";
import { AskedFileCard } from "./hub/files/parts";
import { AskedFileList, AskedHandoverCard, AskedTaskList } from "./hub/tasks/AgentTasks";
import { cn } from "~/lib/utils";
import { useStrayClicks } from "~/session/shownRequest";
import { useShortcutKeys } from "~/state/shortcuts";
import { agoPhrase, shell } from "~/platform";
import { roomActivity } from "./chat/work";
import { decideJoin, isWorking, keepPlaces, respond, useMission, waitingCount, type Card, type CardApproval, type Status } from "~/state/mission";
import { Avatar } from "./chat/Timeline";
import { LogoMark } from "./LogoMark";
import { BackButton } from "./PhoneBack";
import { GithubMark } from "./CloneDialog";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { pickWithArrows } from "./ui/segmented";
import { Skeleton } from "./ui/skeleton";
import { Spinner } from "./ui/spinner";
import "./mission.css";
import { track } from "~/lib/analytics";

export function MissionControl({
  mac,
  onClose,
  onOpen,
  onOpenFolder,
  onClone,
  onJoin,
  onQuickPrompt,
  hub: shared,
  channel = null,
  organizations = [],
  current = null,
}: {
  /** Every organization of this account, to see what waits across all of them. */
  organizations?: MissionOrg[];
  /** The organization in view, whose channels `hub` carries. */
  current?: string | null;
  /** The organization in view: its channels and rooms, to filter by channel and to show the rooms not joined here (ADR 0040). */
  hub?: MissionHub;
  /** The channel to show first; null for all. */
  channel?: string | null;
  mac: boolean;
  onClose: () => void;
  onOpen: (card: Card) => void;
  onOpenFolder: () => void;
  onClone: () => void;
  onJoin: () => void;
  onQuickPrompt: () => void;
}) {
  const keys = useShortcutKeys();
  const places = useRef(new Map<string, number>());
  const every = keepPlaces(useMission(), places.current);
  const [filter, setFilter] = useState<string | null>(channel);
  // Null: every organization. Opened on a channel it starts in that channel's organization.
  // With one organization there is nothing to pick between: everything is in view.
  const [scope, setScope] = useState<string | null>(channel === null || organizations.length <= 1 ? null : current);
  const homes = useHomes();
  const pickScope = (next: string | null) => {
    setScope(next);
    setFilter(null);
  };
  const [group, setGroup] = useState<"status" | "person">(() => (localStorage.getItem(GROUPING) === "person" ? "person" : "status"));
  const pickGroup = (next: "status" | "person") => {
    setGroup(next);
    try {
      localStorage.setItem(GROUPING, next);
    } catch {
      // Only the choice is forgotten.
    }
  };
  const listedRoom = new Map((shared?.rooms ?? []).map((room) => [room.id, room]));
  const inScope = scope === null ? every : every.filter((card) => homes[card.room] === scope);
  const cards = filter === null ? inScope : inScope.filter((card) => listedRoom.get(card.room)?.channel_id === filter);
  const orgOf = new Map(organizations.map((item) => [item.id, item]));
  const channels = shared !== undefined && (scope === null ? organizations.length <= 1 : scope === current) ? shared.channels : [];
  // The channel's rooms this computer is not in: shown so the whole channel is seen here, opened as from the channel.
  const outside = filter === null ? [] : (shared?.rooms ?? []).filter((room) => room.channel_id === filter && !every.some((card) => card.room === room.id));
  const ownerOf = (card: Card): string => listedRoom.get(card.room)?.owner_account_id ?? (card.isHost ? (shared?.me ?? "") : `host:${card.place}`);
  const people = [...new Set(cards.map(ownerOf))].sort((a, b) => (a === shared?.me ? -1 : b === shared?.me ? 1 : 0));
  const personName = (owner: string) => (owner === shared?.me ? t("You") : owner.startsWith("host:") ? owner.slice(5) : (shared?.nameOf(owner) ?? ""));
  // Cards come in once, when mission control opens; one that later moves to another lane does not fade in again.
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setEntering(false), 700);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => track("mission_control_opened"), []);
  const waiting = waitingCount(cards);
  const running = cards.filter(isWorking).length;
  // The times on the cards move on by themselves.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  // Focus moves into mission control when it opens and back where it was when it closes.
  const region = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    region.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  return (
    <section ref={region} tabIndex={-1} aria-label={t("Mission control")} className="mission-in absolute inset-0 z-20 flex flex-col bg-background outline-none">
      <header className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-3 border-b px-4">
        <BackButton />
        <h1 className="shrink-0 text-sm font-semibold tracking-tight">{t("Mission control")}</h1>
        <p className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {cards.length === 0
            ? ""
            : [
                waiting > 0 ? t("{count} waiting for you", { count: String(waiting) }) : t("Nothing waiting for you"),
                running > 0 ? t("{count} running", { count: String(running) }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
        </p>
        <div className="no-drag ms-auto flex items-center gap-1">
          <Button size="xs" variant="ghost-muted" onClick={onQuickPrompt}>
            <MessageSquareIcon /> {t("Quick prompt")}
            {keys("quick-prompt") ? <Kbd className="ms-1">{keys("quick-prompt")}</Kbd> : null}
          </Button>
          <Button size="icon-sm" variant="ghost" className="phone:hidden" title={`${t("Close")} (Esc)`} aria-label={t("Close")} onClick={onClose}>
            <XIcon />
          </Button>
        </div>
      </header>
      {organizations.length > 0 || shared !== undefined ? (
        <div className="flex shrink-0 flex-col gap-2 border-b px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {organizations.length > 1 ? (
            <>
              <Chip on={scope === null} onClick={() => pickScope(null)}>
                {t("All organizations")}
                <Waiting count={waitingCount(every)} />
              </Chip>
              {organizations.map((item) => (
                <Chip key={item.id} on={scope === item.id} onClick={() => pickScope(item.id)}>
                  <span className="-ms-1 flex size-4 items-center justify-center overflow-hidden rounded-[5px] bg-foreground/10 text-[8px] font-semibold">
                    <OrgFace name={item.name} logo={item.logo} />
                  </span>
                  {item.name}
                  <Waiting count={waitingCount(every.filter((card) => homes[card.room] === item.id))} />
                </Chip>
              ))}
            </>
          ) : null}
          <div role="radiogroup" aria-label={t("Group by")} onKeyDown={pickWithArrows} className="ms-auto flex rounded-lg bg-muted p-0.5">
            {(["status", "person"] as const).map((choice) => (
              <button key={choice} type="button" role="radio" aria-checked={group === choice} onClick={() => pickGroup(choice)} className={cn("h-6 rounded-md px-2.5 text-xs text-muted-foreground", group === choice && "bg-background text-foreground shadow-xs")}>
                {choice === "status" ? t("By status") : t("By person")}
              </button>
            ))}
          </div>
        </div>
        {channels.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip on={filter === null} onClick={() => setFilter(null)}>
              {t("All channels")}
            </Chip>
            {channels.map((item) => (
              <Chip key={item.id} on={filter === item.id} onClick={() => setFilter(item.id)}>
                #{item.name}
              </Chip>
            ))}
          </div>
        ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {cards.length === 0 && outside.length === 0 ? (
          <Empty onOpenFolder={onOpenFolder} onClone={onClone} onJoin={onJoin} />
        ) : (
          <div className={cn("mx-auto flex max-w-[90rem] flex-col gap-6 p-4", mac && "pb-6")}>
            {group === "status"
              ? LANES.map((lane) => {
                  const inLane = cards.filter((card) => lane.statuses.includes(card.status));
                  if (inLane.length === 0) return null;
                  return (
                    <section key={lane.id} aria-labelledby={`lane-${lane.id}`} className="flex flex-col gap-2.5">
                      <h2 id={`lane-${lane.id}`} className="flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
                        <span className={cn("size-1.5 rounded-full", lane.dot)} />
                        {t(lane.label)}
                        <span className="tabular-nums text-muted-foreground/70">{inLane.length}</span>
                      </h2>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-3">
                        {inLane.map((card) => (
                          <SessionCard key={card.room} card={card} org={scope === null ? orgOf.get(homes[card.room] ?? "") : undefined} index={entering ? cards.indexOf(card) : null} onOpen={() => onOpen(card)} />
                        ))}
                      </div>
                    </section>
                  );
                })
              : people.map((owner) => {
                  const theirs = cards.filter((card) => ownerOf(card) === owner);
                  return (
                    <section key={owner} aria-label={personName(owner)} className="flex flex-col gap-2.5">
                      <h2 className="flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
                        {/* A host known only by name (a room outside the organization in view) still gets a face from that name. */}
                        <PersonAvatar profile={undefined} account={owner} name={personName(owner)} size={18} />
                        {personName(owner)}
                        <span className="tabular-nums text-muted-foreground/70">{theirs.length}</span>
                      </h2>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-3">
                        {theirs.map((card) => (
                          <SessionCard key={card.room} card={card} org={scope === null ? orgOf.get(homes[card.room] ?? "") : undefined} index={entering ? cards.indexOf(card) : null} onOpen={() => onOpen(card)} />
                        ))}
                      </div>
                    </section>
                  );
                })}
            {outside.length > 0 && shared !== undefined ? (
              <section aria-labelledby="lane-outside" className="flex flex-col gap-2.5">
                <h2 id="lane-outside" className="flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
                  {t("Others in this channel")}
                  <span className="tabular-nums text-muted-foreground/70">{outside.length}</span>
                </h2>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-2">
                  {outside.map((room) => (
                    <button key={room.id} type="button" onClick={() => shared.onOpenRoom(room)} className="flex min-w-0 items-center gap-2.5 rounded-xl bg-card/60 px-3 py-2.5 text-start ring-1 ring-foreground/8 hover:bg-card hover:ring-foreground/14">
                      <PersonAvatar profile={undefined} account={room.owner_account_id} name={shared.nameOf(room.owner_account_id)} size={22} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{room.title ?? t("New session")}</span>
                        <span className="block truncate text-2xs text-muted-foreground">{[shared.nameOf(room.owner_account_id), room.status === "running" || room.status === "waiting" ? roomActivity(room.activity) || t("Running") : t(room.status)].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className={cn("size-1.5 shrink-0 rounded-full", room.status === "running" || room.status === "waiting" ? "bg-success" : room.status === "offline" ? "bg-muted-foreground/30" : "bg-muted-foreground/60")} />
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}

function Empty({ onOpenFolder, onClone, onJoin }: { onOpenFolder: () => void; onClone: () => void; onJoin: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <LogoMark className="size-9 text-muted-foreground" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("No sessions running")}</p>
        <p className="max-w-[38ch] text-xs leading-relaxed text-muted-foreground">{t("Sessions you host or join show up here, with what each agent is doing and what waits for you.")}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {shell().can.host ? (
          <>
            <Button size="sm" onClick={onOpenFolder}>
              <FolderPlusIcon /> {t("Open a project folder")}
            </Button>
            <Button size="sm" variant="outline" onClick={onClone}>
              <GithubMark /> {t("Clone from GitHub")}
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="outline" onClick={onJoin}>
          <LinkIcon /> {t("Join with a link")}
        </Button>
      </div>
    </div>
  );
}

const GROUPING = "plural.mission.grouping";

/** What mission control knows of the organization in view. */
export interface MissionHub {
  me: string;
  channels: { id: string; name: string }[];
  rooms: SharedRoom[];
  nameOf: (account: string) => string;
  onOpenRoom: (room: SharedRoom) => void;
}

export interface MissionOrg {
  id: string;
  name: string;
  logo: string | null;
}

function Waiting({ count }: { count: number }) {
  return count > 0 ? <span className="-me-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 text-[10px] font-semibold text-attention-contrast tabular-nums">{count}</span> : null;
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs ring-1 ring-border text-muted-foreground hover:text-foreground", on && "bg-accent text-foreground ring-transparent")}>
      {children}
    </button>
  );
}

/** Cards sit in lanes by what they need: you first, then work in progress, then the rest. */
const LANES: { id: string; label: string; dot: string; statuses: Status[] }[] = [
  { id: "you", label: "Waiting for you", dot: "bg-attention", statuses: ["approval", "question", "join"] },
  { id: "working", label: "Working", dot: "bg-success", statuses: ["running", "connecting"] },
  { id: "idle", label: "Ready for a prompt", dot: "bg-muted-foreground/40", statuses: ["idle"] },
  { id: "offline", label: "Not connected", dot: "bg-transparent ring-1 ring-inset ring-muted-foreground/50", statuses: ["offline"] },
];

const STATUS: Record<Status, { label: string; dot: string }> = {
  approval: { label: "Needs your approval", dot: "bg-attention" },
  question: { label: "Has a question", dot: "bg-info" },
  join: { label: "Someone wants to join", dot: "bg-attention" },
  running: { label: "Running", dot: "bg-success" },
  connecting: { label: "Connecting", dot: "bg-muted-foreground/50" },
  idle: { label: "Done", dot: "bg-muted-foreground/40" },
  offline: { label: "Offline", dot: "bg-transparent ring-1 ring-inset ring-muted-foreground/50" },
};

function SessionCard({ card, org, index, onOpen }: { card: Card; org?: MissionOrg; index: number | null; onOpen: () => void }) {
  const status = card.status === "idle" && card.lastPrompt === null ? { ...STATUS.idle, label: "New" } : STATUS[card.status];
  const needsYou = card.status === "approval" || card.status === "question" || card.status === "join";
  const when = agoPhrase(new Date(card.lastActivity).toISOString());
  // The card is a plain container; its title is the one control that opens the session, stretched
  // over the card so a click anywhere outside the approval and question buttons opens it too.
  return (
    <article
      aria-label={card.title}
      style={index === null ? undefined : { animationDelay: `${Math.min(index, 8) * 30}ms` }}
      className={cn(
        index !== null && "mission-card",
        "group relative flex flex-col gap-3 rounded-xl bg-card/60 p-3.5 text-left ring-1 ring-foreground/8 transition-[background-color,box-shadow,translate] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-px hover:bg-card hover:ring-foreground/14 has-[[data-open]:focus-visible]:ring-2 has-[[data-open]:focus-visible]:ring-ring",
        needsYou && "ring-attention/30 hover:ring-attention/45",
        card.status === "question" && "ring-info/30 hover:ring-info/45",
        card.status === "offline" && "opacity-70",
      )}
    >
      <div className="flex items-center gap-2 text-2xs">
        <span className={cn("size-1.5 shrink-0 rounded-full", status.dot)} />
        <span className={cn("font-medium", needsYou ? "text-foreground" : "text-muted-foreground")}>{t(status.label)}</span>
        {org !== undefined ? (
          <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
            <span aria-hidden>·</span>
            <span className="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-[4px] bg-foreground/10 text-[7px] font-semibold">
              <OrgFace name={org.name} logo={org.logo} />
            </span>
            <span className="truncate">{org.name}</span>
          </span>
        ) : null}
        <span className="ms-auto text-muted-foreground tabular-nums">{when}</span>
      </div>

      <div className="min-w-0 space-y-1">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug break-words">
          <button type="button" data-open onClick={onOpen} title={t("Open the session")} className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']">
            {card.title}
          </button>
        </h3>
        <p className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          {card.kind === "hosted" ? <FolderIcon className="size-3 shrink-0" /> : <Avatar name={card.place || card.room} className="size-3" />}
          <span className="truncate">{card.kind === "hosted" ? card.place : card.place ? t("Hosted by {name}", { name: card.place }) : t("Joined session")}</span>
        </p>
      </div>

      {card.approvals.length > 0 ? (
        <ApprovalBlock key={card.approvals[0]!.id} room={card.room} approval={card.approvals[0]!} more={card.approvals.length - 1} />
      ) : card.questions.length > 0 ? (
        <QuestionBlock question={card.questions[0]!} more={card.questions.length - 1} onOpen={onOpen} />
      ) : card.joins.length > 0 ? (
        <JoinBlock key={card.joins[0]!.id} room={card.room} request={card.joins[0]!} more={card.joins.length - 1} />
      ) : card.doing !== null ? (
        <p className="flex min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 py-2 text-xs text-foreground/85">
          <Spinner size="xs" tone="muted" />
          <span className="truncate">{t(card.doing.text, { thing: card.doing.thing })}</span>
        </p>
      ) : card.status === "running" ? (
        <p className="flex min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 py-2 text-xs text-foreground/85">
          <Spinner size="xs" tone="muted" />
          <span className="truncate">{t("Thinking…")}</span>
        </p>
      ) : card.status === "connecting" ? (
        <div aria-busy="true" className="flex flex-col gap-1.5 rounded-lg bg-foreground/[0.035] px-2.5 py-2">
          <span className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <Spinner size="xs" tone="muted" /> {t("Connecting to the session…")}
          </span>
          <Skeleton className="h-3 w-[85%] rounded-full" />
          <Skeleton className="h-3 w-[60%] rounded-full" />
        </div>
      ) : card.status === "offline" ? (
        <p className="rounded-lg bg-foreground/[0.035] px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">{t("Its engine is not answering. Open the session to reconnect.")}</p>
      ) : card.waitingOnHost > 0 ? (
        <p className="rounded-lg bg-foreground/[0.035] px-2.5 py-2 text-xs text-muted-foreground">{t("Waiting for the host to approve")}</p>
      ) : card.status === "idle" ? (
        card.lastPrompt ? (
          // The title is usually the first prompt; it is not repeated underneath.
          card.lastPrompt.startsWith(card.title.trim().replace(/\s*(…|\.\.\.)$/, "")) ? null : (
          <div className="min-w-0 space-y-0.5">
            <p className="text-2xs text-muted-foreground">{t("Last prompt")}</p>
            <p className="line-clamp-2 text-xs leading-relaxed text-foreground/75">{card.lastPrompt}</p>
          </div>
          )
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">{t("Ready for the first prompt")}</p>
        )
      ) : null}

      <div className="mt-auto flex items-center gap-3">
        <People people={card.people} />
        {card.context !== null && card.context >= 0.01 ? <ContextMeter share={card.context} /> : null}
      </div>
    </article>
  );
}

/** An answer sent from a card: busy until the host takes it, and why it did not. */
function useAnswer() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const answer = (send: () => Promise<void>) => {
    setBusy(true);
    setFailed(null);
    send()
      .catch((error: unknown) => setFailed(error instanceof Error && error.message.trim() ? t("Could not send: {reason}", { reason: heard(error.message.trim()) }) : t("Could not send. Try again.")))
      .finally(() => setBusy(false));
  };
  return { busy, failed, answer };
}

function Failed({ text }: { text: string | null }) {
  return text ? (
    <span role="alert" className="min-w-0 text-2xs text-destructive-foreground">
      {text}
    </span>
  ) : null;
}

function ApprovalBlock({ room, approval, more }: { room: string; approval: CardApproval; more: number }) {
  const { busy, failed, answer } = useAnswer();
  const stray = useStrayClicks();
  // The whole command, never a clipped line: this is what the person allows.
  const tasks = askedTasks(approval.call);
  const file = askedFile(approval.call);
  const files = askedFiles(approval.call);
  const handover = askedHandover(approval.call);
  const subject = approval.folder ? approval.folder.folder : callText(approval.call).trim();
  return (
    <div className="relative z-10 space-y-2 rounded-lg bg-attention/[0.08] p-2.5 ring-1 ring-attention/20">
      <p className="flex items-center gap-1.5 text-2xs font-medium text-attention-foreground">
        <ShieldAlertIcon className="size-3.5" />
        {approval.folder ? t("Wants to open a folder") : tasks !== null ? (tasks.channel === null ? t("Wants to add tasks to its channel") : t("Wants to add tasks to #{channel}", { channel: tasks.channel })) : file !== null ? (file.file !== null ? t("Wants to send a new version of a team file") : file.channel === null ? t("Wants to send a file to its channel") : t("Wants to send a file to #{channel}", { channel: file.channel })) : handover !== null ? (handover.to === null ? t("Wants to hand a task to whoever takes it first") : t("Wants to hand a task over to {name}", { name: handover.to })) : t("Wants to use {tool}", { tool: displayName(approval.call.name) })}
        {more > 0 ? <span className="ms-auto font-normal text-muted-foreground">{t("+{count} more", { count: String(more) })}</span> : null}
      </p>
      {approval.askedBy !== null ? <p className="text-2xs text-muted-foreground">{t("{who}'s prompt started this run", { who: approval.askedBy })}</p> : null}
      {tasks !== null ? (
        <AskedTaskList asked={tasks} />
      ) : file !== null ? (
        <AskedFileCard asked={file} onLook={null} />
      ) : files !== null ? (
        <AskedFileList asked={files} />
      ) : handover !== null ? (
        <AskedHandoverCard asked={handover} />
      ) : subject ? (
        <pre tabIndex={0} aria-label={t("Full command")} className="max-h-40 overflow-auto rounded-md bg-background/60 px-2 py-1.5 font-mono text-2xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90 outline-none ring-1 ring-foreground/8 focus-visible:ring-2 focus-visible:ring-ring">{subject}</pre>
      ) : null}
      {warningsOf(approval).map((warning) => (
        <p key={warning} className="text-2xs text-destructive-foreground">
          {warning}
        </p>
      ))}
      <div onClickCapture={stray} className="flex items-center gap-1.5">
        <Button size="xs" disabled={busy} onClick={() => answer(() => respond(room, approval.id, approval.folder ? "read" : "once"))}>
          {busy ? <Spinner size="xs" /> : null}
          {approval.folder ? t("Allow reading") : t("Allow once")}
        </Button>
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => answer(() => respond(room, approval.id, "reject"))}>
          {t("Reject")}
        </Button>
        <Failed text={failed} />
      </div>
    </div>
  );
}

function QuestionBlock({ question, more, onOpen }: { question: QuestionView; more: number; onOpen: () => void }) {
  return (
    <div className="relative z-10 space-y-2 rounded-lg bg-info/[0.07] p-2.5 ring-1 ring-info/20">
      <p className="flex items-center gap-1.5 text-2xs font-medium text-info-foreground">
        <CircleHelpIcon className="size-3.5" />
        {t("The agent asks")}
        {more > 0 ? <span className="ms-auto font-normal text-muted-foreground">{t("+{count} more", { count: String(more) })}</span> : null}
      </p>
      <p className="line-clamp-2 text-xs leading-relaxed text-foreground/90">{question.items[0].question}</p>
      <Button
        size="xs"
        variant="outline"
        onClick={onOpen}
      >
        {t("Answer")}
      </Button>
    </div>
  );
}

function JoinBlock({ room, request, more }: { room: string; request: JoinRequestView; more: number }) {
  const { busy, failed, answer } = useAnswer();
  const stray = useStrayClicks();
  return (
    <div className="relative z-10 space-y-2 rounded-lg bg-attention/[0.08] p-2.5 ring-1 ring-attention/20">
      <p className="flex items-center gap-1.5 text-2xs font-medium text-attention-foreground">
        <DoorOpenIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 break-words">{t("{name} wants to join", { name: request.name })}</span>
        {more > 0 ? <span className="ms-auto font-normal text-muted-foreground">{t("+{count} more", { count: String(more) })}</span> : null}
      </p>
      <div onClickCapture={stray} className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" disabled={busy} onClick={() => answer(() => decideJoin(room, request.id, "allow"))}>
          {busy ? <Spinner size="xs" /> : null}
          {t("Let in")}
        </Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => answer(() => decideJoin(room, request.id, "viewer"))}>
          {t("Watch only")}
        </Button>
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => answer(() => decideJoin(room, request.id, "deny"))}>
          {t("Deny")}
        </Button>
        <Failed text={failed} />
      </div>
    </div>
  );
}

function People({ people }: { people: Participant[] }) {
  const shown = people.slice(0, 4);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className="flex -space-x-1.5">
        {shown.map((person) => (
          <span key={person.id} className={cn("rounded-full ring-2 ring-card", !person.connected && "opacity-40 grayscale")} title={`${person.name}${person.connected ? "" : ` (${t("away")})`}`}>
            <Avatar name={person.name} className="size-5" />
          </span>
        ))}
      </div>
      <span className="truncate text-2xs text-muted-foreground tabular-nums">
        {people.length === 1 ? people[0]!.name : people.length > 1 ? t("{count} people", { count: String(people.length) }) : ""}
      </span>
    </div>
  );
}

function ContextMeter({ share }: { share: number }) {
  const percent = Math.min(100, Math.round(share * 100));
  return (
    <span className="ms-auto flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums" title={t("Context used")}>
      <span className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10">
        <span className={cn("block h-full rounded-full", percent >= 80 ? "bg-warning" : "bg-foreground/45")} style={{ width: `${Math.max(percent, 3)}%` }} />
      </span>
      {percent}%
    </span>
  );
}
