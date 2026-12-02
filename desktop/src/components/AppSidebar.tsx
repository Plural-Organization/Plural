// Projects and their sessions, laid out like T3 Code's sidebar (https://github.com/pingdotgg/t3code,
// MIT License): a folder per project, its sessions under it, the running ones marked.
import { usePreferences } from "~/state/preferences";
import { Spinner } from "./ui/spinner";
import { Skeleton } from "./ui/skeleton";
import { t } from "~/i18n";
import { LayoutGridIcon, ChevronRightIcon, DoorOpenIcon, EllipsisIcon, LinkIcon, FolderIcon, PowerIcon, Trash2Icon, FolderPlusIcon, PanelLeftCloseIcon, PlusIcon, SendIcon, Settings2Icon, SquarePenIcon, GitBranchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { ago, folderName } from "~/platform";
import { LogoMark } from "./LogoMark";
import { MyAvatar } from "./MyAvatar";
import { Button } from "./ui/button";
import { ResizeHandle } from "./ResizeHandle";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { TelegramMark } from "./TelegramDialog";
import { TeamSwitch } from "./TeamSwitch";
import { Avatar } from "./chat/Timeline";
import type { Account, TelegramStatus } from "~/platform";

export interface Thread {
  room: string;
  title: string;
  updatedAt: string;
  running: boolean;
  starting: boolean;
  people: number;
  /** The session it was branched from, when that one is in the same project. */
  parent: string | null;
}

export interface Project {
  folder: string;
  threads: Thread[];
}

interface AppSidebarProps {
  projects: Project[];
  active: string | null;
  name: string;
  mac: boolean;
  account: Account | null;
  telegram: TelegramStatus | null;
  onSettings: (section?: "account" | "connectors" | "sharing") => void;
  width: number;
  onWidth: (width: number) => void;
  onCollapse: () => void;
  onOpenFolder: () => void;
  onNewSession: (folder: string) => void;
  onOpen: (folder: string, room: string) => void;
  onStop: (room: string) => void;
  onDelete: (room: string) => void;
  /** Sessions this person joined on someone else's computer. */
  joined: { room: string; host: string | null; seenAt: number }[];
  onJoin: () => void;
  onOpenJoined: (room: string) => void;
  onLeave: (room: string) => void;
  /** Mission control: whether it is open, and how many things wait for this person. */
  mission?: { open: boolean; waiting: number; onToggle: () => void };
  /** The saved sessions are not read yet: projects show rows of placeholders. */
  loading?: boolean;
  /** A new session is being started in this folder: its row is there at once. */
  pending?: string | null;
}


export function AppSidebar({ projects, active, name, mac, account, telegram, onSettings, width, onWidth, onCollapse, onOpenFolder, onNewSession, onOpen, onStop, onDelete, joined, onJoin, onOpenJoined, onLeave, mission, loading = false, pending = null }: AppSidebarProps) {
  const prefs = usePreferences();
  const SHOWN = prefs.perProject;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Sessions whose branches are folded the other way from the default: open around the session on
  // screen, shut elsewhere.
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const toggle = (set: Set<string>, folder: string) => {
    const next = new Set(set);
    if (next.has(folder)) next.delete(folder);
    else next.add(folder);
    return next;
  };

  return (
    <aside data-app-sidebar className="relative flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground" style={{ width }}>
      <ResizeHandle side="left" width={width} onWidth={onWidth} />
      <div className={cn("drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-3", mac && "ps-20")}>
        <LogoMark className="size-4 text-foreground" />
        <span className="text-sm font-semibold tracking-tight">Plural</span>
        <div className="no-drag ms-auto flex items-center">
          <Button size="icon-sm" variant="ghost" title="Open a project folder" onClick={onOpenFolder}>
            <FolderPlusIcon />
          </Button>
          <Button size="icon-sm" variant="ghost" title="Hide the sidebar (⌘B)" onClick={onCollapse}>
            <PanelLeftCloseIcon />
          </Button>
        </div>
      </div>

      <div className="px-2 pb-2">
        <button
          type="button"
          onClick={() => (projects[0] ? onNewSession(projects[0].folder) : onOpenFolder())}
          className="flex h-8 w-full items-center gap-2 rounded-[var(--control-radius)] px-(--sidebar-row-content-inset) text-sm hover:bg-sidebar-row-hover"
        >
          <SquarePenIcon className="size-4 text-(--sidebar-icon-color)" />
          {t("New session")}
          <kbd className="ms-auto font-sans text-2xs text-sidebar-muted-foreground">⌘N</kbd>
        </button>
        <button
          type="button"
          onClick={onJoin}
          className="flex h-8 w-full items-center gap-2 rounded-[var(--control-radius)] px-(--sidebar-row-content-inset) text-sm hover:bg-sidebar-row-hover"
        >
          <LinkIcon className="size-4 text-(--sidebar-icon-color)" />
          {t("Join a session")}
          <kbd className="ms-auto font-sans text-2xs text-sidebar-muted-foreground">⌘J</kbd>
        </button>
        {mission ? (
          <button
            type="button"
            onClick={mission.onToggle}
            data-active={mission.open || undefined}
            className="group/mission flex h-8 w-full items-center gap-2 rounded-[var(--control-radius)] px-(--sidebar-row-content-inset) text-sm hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:font-medium"
          >
            <LayoutGridIcon className="size-4 text-(--sidebar-icon-color)" />
            {t("Mission control")}
            {mission.waiting > 0 ? (
              <span className="ms-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-warning px-1 text-2xs font-semibold text-black tabular-nums" aria-label={t("{count} waiting for you", { count: String(mission.waiting) })}>
                {mission.waiting}
              </span>
            ) : (
              <kbd className="ms-auto font-sans text-2xs text-sidebar-muted-foreground">⌘⇧M</kbd>
            )}
          </button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {joined.length > 0 ? (
          <>
            <p className="px-(--sidebar-row-content-inset) pt-2 pb-1 text-xs font-medium text-sidebar-muted-foreground">{t("Joined")}</p>
            <div className="mb-2 flex flex-col gap-px">
              {joined.map((item) => (
                <div key={item.room} className="group/row relative">
                  <button
                    type="button"
                    data-active={active === item.room || undefined}
                    onClick={() => onOpenJoined(item.room)}
                    title={item.host ? `Hosted by ${item.host}` : item.room}
                    className="flex h-8 w-full min-w-0 items-center gap-2 rounded-[var(--control-radius)] px-(--sidebar-row-content-inset) text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:font-medium data-active:text-sidebar-foreground"
                  >
                    <Avatar name={item.host ?? item.room} className="size-4" />
                    <span className="min-w-0 flex-1 truncate">{item.host ? `${item.host}'s session` : "Joined session"}</span>
                    <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums group-hover/row:opacity-0">{ago(new Date(item.seenAt).toISOString())}</span>
                  </button>
                  <Menu>
                    <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="absolute end-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 data-popup-open:opacity-100" />} aria-label="Joined session actions">
                      <EllipsisIcon />
                    </MenuTrigger>
                    <MenuPopup align="end" className="min-w-48">
                      <MenuItem variant="destructive" onClick={() => onLeave(item.room)}>
                        <DoorOpenIcon /> {t("Leave and forget")}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </div>
              ))}
            </div>
          </>
        ) : null}
        <p className="px-(--sidebar-row-content-inset) pt-2 pb-1 text-xs font-medium text-sidebar-muted-foreground">{t("Projects")}</p>
        {projects.length === 0 ? (
          <button type="button" onClick={onOpenFolder} className="mx-1 mt-1 flex w-[calc(100%-0.5rem)] flex-col items-start gap-1 rounded-xl border border-dashed p-3 text-left text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover">
            <FolderPlusIcon className="size-4" />
            {t("Open a project folder to start a session there.")}
          </button>
        ) : null}
        {projects.map((project) => {
          const isCollapsed = prefs.foldProjects !== collapsed.has(project.folder);
          const showAll = expanded.has(project.folder);
          return (
            <div key={project.folder} className="mb-1">
              <div className="group/project flex h-8 items-center rounded-[var(--control-radius)] hover:bg-sidebar-row-hover">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 px-(--sidebar-row-content-inset) text-sm"
                  onClick={() => setCollapsed((set) => toggle(set, project.folder))}
                  title={project.folder}
                >
                  <ChevronRightIcon className={cn("size-3.5 shrink-0 text-(--sidebar-icon-color) transition-transform", !isCollapsed && "rotate-90")} />
                  <FolderIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                  <span className="min-w-0 truncate font-medium">{folderName(project.folder)}</span>
                </button>
                <Button size="icon-xs" variant="ghost" className="me-1 opacity-0 group-hover/project:opacity-100" title="New session here" onClick={() => onNewSession(project.folder)}>
                  <PlusIcon />
                </Button>
              </div>
              {!isCollapsed ? (
                <div className="mt-0.5 flex flex-col gap-px">
                  {pending === project.folder ? (
                    <div className="flex h-8 items-center gap-2 px-(--sidebar-row-content-inset) text-sm text-sidebar-muted-foreground ps-9" aria-busy="true">
                      <Spinner size="xs" />
                      <span className="min-w-0 flex-1 truncate">{t("Starting the agent…")}</span>
                    </div>
                  ) : null}
                  {loading && project.threads.length === 0 ? (
                    <div aria-busy="true" className="flex flex-col gap-1.5 py-1.5 ps-9 pe-3">
                      <span className="sr-only" role="status">{t("Loading…")}</span>
                      <Skeleton className="h-3.5 w-[82%] rounded-full" />
                      <Skeleton className="h-3.5 w-[64%] rounded-full" />
                      <Skeleton className="h-3.5 w-[74%] rounded-full" />
                    </div>
                  ) : null}
                  {(() => {
                    const forest = threadForest(project.threads);
                    const shown = showAll ? forest : forest.slice(0, SHOWN);
                    const rows: ReactNode[] = [];
                    const walk = (node: ThreadNode, depth: number) => {
                      const open = node.children.length > 0 && (node.thread.room === active || holds(node, active)) !== flipped.has(node.thread.room);
                      rows.push(
                        <ThreadRow
                          key={node.thread.room}
                          thread={node.thread}
                          depth={depth}
                          active={active === node.thread.room}
                          branches={node.children.length}
                          open={open}
                          onToggle={() => setFlipped((set) => toggle(set, node.thread.room))}
                          onOpen={() => onOpen(project.folder, node.thread.room)}
                          onStop={() => onStop(node.thread.room)}
                          onDelete={() => onDelete(node.thread.room)}
                        />,
                      );
                      if (open) node.children.forEach((child) => walk(child, depth + 1));
                    };
                    shown.forEach((node) => walk(node, 0));
                    return (
                      <>
                        {rows}
                        {forest.length > SHOWN ? (
                          <button type="button" onClick={() => setExpanded((set) => toggle(set, project.folder))} className="h-7 ps-9 text-left text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground">
                            {showAll ? t("Show less") : t("Show {count} more", { count: forest.length - SHOWN })}
                          </button>
                        ) : null}
                      </>
                    );
                  })()}
                  {project.threads.length === 0 && !loading && pending !== project.folder ? <p className="h-7 ps-9 text-xs leading-7 text-sidebar-muted-foreground">{t("No sessions yet")}</p> : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>


      <TeamSwitch onSetUp={() => onSettings("sharing")} />
      <div className="flex shrink-0 items-center gap-1 border-t border-sidebar-border p-2">
        <button
          type="button"
          onClick={() => onSettings("account")}
          className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-[var(--control-radius)] px-2 text-left hover:bg-sidebar-row-hover"
        >
          <MyAvatar seed={account?.email ?? name ?? "?"} className="size-6" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm leading-tight">{account?.linked ? (account.email ?? name) : name}</span>
            <span className="block truncate text-2xs leading-tight text-sidebar-muted-foreground">{account?.linked ? t("Plural account") : t("Sign in")}</span>
          </span>
        </button>
        <Button size="icon-sm" variant="ghost" title={`Telegram: ${telegram?.state === "on" ? `@${telegram.bot}` : "not connected"}`} onClick={() => onSettings("connectors")} className="relative">
          {telegram?.state === "on" ? <TelegramMark className="size-4" /> : <SendIcon className="text-(--sidebar-icon-color)" />}
          {telegram?.state === "on" ? <span className="absolute end-1 top-1 size-1.5 rounded-full bg-success ring-2 ring-sidebar" /> : null}
        </Button>
        <Button size="icon-sm" variant="ghost" title="Settings" onClick={() => onSettings()}>
          <Settings2Icon />
        </Button>
      </div>
    </aside>
  );
}

interface ThreadNode {
  thread: Thread;
  children: ThreadNode[];
}

/** A project's sessions with each branch under the session it came from, in the list's order. */
function threadForest(threads: Thread[]): ThreadNode[] {
  const rooms = new Set(threads.map((thread) => thread.room));
  const nodes = new Map(threads.map((thread) => [thread.room, { thread, children: [] as ThreadNode[] }]));
  const roots: ThreadNode[] = [];
  for (const thread of threads) {
    const node = nodes.get(thread.room)!;
    const parent = thread.parent !== null && rooms.has(thread.parent) && !descends(thread.parent, thread.room, threads) ? nodes.get(thread.parent) : undefined;
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
  }
  return roots;
}

/** Whether `room` is `ancestor` or comes from it, so a loop in the links cannot hide sessions. */
function descends(room: string, ancestor: string, threads: Thread[]): boolean {
  const parents = new Map(threads.map((thread) => [thread.room, thread.parent]));
  const seen = new Set<string>();
  for (let at: string | null | undefined = room; at; at = parents.get(at)) {
    if (at === ancestor) return true;
    if (seen.has(at)) return false;
    seen.add(at);
  }
  return false;
}

function holds(node: ThreadNode, room: string | null): boolean {
  return room !== null && node.children.some((child) => child.thread.room === room || holds(child, room));
}

function ThreadRow({ thread, depth, active, branches, open, onToggle, onOpen, onStop, onDelete }: { thread: Thread; depth: number; active: boolean; branches: number; open: boolean; onToggle: () => void; onOpen: () => void; onStop: () => void; onDelete: () => void }) {
  // Branches step in under their session; the glyph says what they are.
  const inset = `${2.25 + Math.max(0, depth - 1) * 0.875}rem`;
  return (
    <div className="group/row relative">
      <button
        type="button"
        data-active={active || undefined}
        onClick={onOpen}
        style={{ paddingInlineStart: depth > 0 ? inset : undefined }}
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-[var(--control-radius)] ps-9 pe-2 text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:font-medium data-active:text-sidebar-foreground"
      >
        {depth > 0 ? <GitBranchIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color) opacity-70" aria-label={t("Branch")} /> : null}
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {branches > 0 && !open ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-sidebar-muted-foreground tabular-nums" title={branches === 1 ? t("1 branch") : t("{count} branches", { count: branches })}>
            <GitBranchIcon className="size-3" />
            {branches}
          </span>
        ) : null}
        {thread.starting ? (
          <span className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-warning" title="Starting" />
        ) : thread.running ? (
          <span className="size-1.5 shrink-0 rounded-full bg-success" title="Hosted now" />
        ) : null}
        <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums group-hover/row:opacity-0">{ago(thread.updatedAt)}</span>
      </button>
      {branches > 0 ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={open ? t("Hide branches") : t("Show branches")}
          title={open ? t("Hide branches") : t("Show branches")}
          style={{ insetInlineStart: depth > 0 ? `calc(${inset} - 1.25rem)` : "1rem" }}
          className="absolute top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded-sm text-(--sidebar-icon-color) opacity-60 transition-opacity duration-200 hover:bg-sidebar-row-hover hover:opacity-100 focus-visible:opacity-100 group-hover/row:opacity-100"
        >
          <ChevronRightIcon className={cn("size-3 transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]", open && "rotate-90")} />
        </button>
      ) : null}
      <Menu>
        <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="absolute end-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 data-popup-open:opacity-100" />} aria-label="Session actions">
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="min-w-52">
          {thread.running ? (
            <MenuItem onClick={onStop}>
              <PowerIcon /> {t("Stop hosting")}
            </MenuItem>
          ) : null}
          <MenuItem variant="destructive" onClick={onDelete}>
            <Trash2Icon /> {t("Delete for everyone…")}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
