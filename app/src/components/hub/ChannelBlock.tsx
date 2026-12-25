// A channel in the organization's list: under its line, the sessions others run in it, by person,
// then its discussions, so it is plain what belongs where. One's own sessions are at the top of the
// sidebar. Every level folds, and what is folded is remembered on this computer. A session shows
// its state on its dot, and more on hover.
import { PreviewCard } from "@base-ui/react/preview-card";
import { ArchiveIcon, BookMarkedIcon, BookOpenIcon, CheckIcon, ChevronRightIcon, DoorOpenIcon, EllipsisIcon, EyeOffIcon, HashIcon, LockIcon, LockOpenIcon, MessagesSquareIcon, PencilIcon, PlugIcon, PlusIcon, SquareTerminalIcon, UsersIcon, XIcon } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import type { HubChannel, OrgMember, RoomEntryRequest, RoomVisibility, SharedRoom, Topic } from "@plural/client";
import { lang, t } from "~/i18n";
import { PersonAvatar } from "./people";
import { cn } from "~/lib/utils";
import { STATE_ORDER, type RoomState } from "~/lib/roomState";
import type { WayIn } from "~/state/hub";
import { shell } from "~/platform";
import { roomActivity } from "../chat/work";
import type { HubAsk } from "../HubDialogs";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger, useMenuAt } from "../ui/menu";
import { useRoomDoor } from "./RoomEntry";
import { StateDot } from "./SidebarRooms";

const FOLDED = "plural.sidebar.folded";
const TOPICS_SHOWN = 6;

const DOT: Record<SharedRoom["status"], string> = {
  running: "bg-success",
  waiting: "bg-attention",
  idle: "bg-success",
  offline: "bg-muted-foreground/40",
  archived: "bg-muted-foreground/40",
};

function readFolded(): Set<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(FOLDED) ?? "[]");
    return new Set(Array.isArray(kept) ? kept.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

/** What is folded in the list, kept across restarts. */
export function useFolded(): { folded: (key: string) => boolean; toggle: (key: string) => void } {
  const [set, setSet] = useState(readFolded);
  const toggle = useCallback((key: string) => {
    setSet((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(FOLDED, JSON.stringify([...next]));
      } catch {
        // A full or blocked storage only forgets the folding.
      }
      return next;
    });
  }, []);
  return { folded: (key) => set.has(key), toggle };
}

/** "3 min ago", in the app's language. */
export function ago(at: string): string {
  const seconds = Math.round((new Date(at).getTime() - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(lang(), { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [["second", 60], ["minute", 60], ["hour", 24], ["day", 7], ["week", 4.35], ["month", 12], ["year", Infinity]];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) return format.format(Math.round(value), unit);
    value /= size;
  }
  return format.format(Math.round(value), "year");
}

function Group({ id, label, count, folded, onToggle, action, children }: { id: string; label: string; count: number; folded: boolean; onToggle: () => void; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="group/group">
      <div className="flex h-6 items-center ps-2 pe-1 phone:h-9">
        <button type="button" id={id} aria-expanded={!folded} onClick={onToggle} title={folded ? t("Show {group}", { group: label }) : t("Hide {group}", { group: label })} className="flex min-w-0 flex-1 items-center gap-1 text-start text-2xs font-medium text-sidebar-muted-foreground/80 outline-none hover:text-sidebar-foreground focus-visible:text-sidebar-foreground">
          <span className="truncate">{label}</span>
          {folded ? <span className="tabular-nums opacity-70">{count}</span> : null}
          <ChevronRightIcon className={cn("size-3 shrink-0 opacity-0 transition-[transform,opacity] duration-150 group-hover/group:opacity-100 motion-reduce:transition-none", !folded && "rotate-90", folded && "opacity-100")} />
        </button>
        {action}
      </div>
      {folded ? null : <div className="flex flex-col gap-px pb-1">{children}</div>}
    </section>
  );
}

/** A session's card on hover: what it is, who is in it and what its agent does now. */
export function RoomPreview({ room, ownerName, repo, way, onOpen, onAskIn, children }: { room: SharedRoom; ownerName: string; repo: string | null; way: WayIn; onOpen: () => void; onAskIn: () => void; children: ReactNode }) {
  const outside = room.entry === "none" || room.entry === "asked";
  const away = way.kind === "away" || room.status === "offline";
  const [open, setOpen] = useState(false);
  // Whoever clicked the row wants the session, not its card over the chat, until the pointer comes back.
  const clicked = useRef(false);
  const press = (): void => {
    clicked.current = true;
    setOpen(false);
  };
  return (
    <PreviewCard.Root open={open} onOpenChange={(next) => setOpen(next && !clicked.current)}>
      <PreviewCard.Trigger render={<div />} delay={450} closeDelay={120} onClickCapture={press} onPointerLeave={() => (clicked.current = false)}>
        {children}
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner side="right" align="start" sideOffset={10} className="z-50">
          <PreviewCard.Popup className="w-72 origin-(--transform-origin) rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <div className="flex items-start gap-2.5">
              <span className="relative shrink-0">
                <PersonAvatar profile={undefined} account={room.owner_account_id} name={ownerName || undefined} size={36} />
                <span className={cn("absolute -end-0.5 -bottom-0.5 size-3 rounded-full border-2 border-popover", DOT[room.status])} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="line-clamp-4 text-sm font-semibold wrap-break-word">{room.title ?? t("New session")}</p>
                <p className="truncate text-xs text-muted-foreground">{[ownerName, repo].filter(Boolean).join(" · ")}</p>
              </div>
            </div>
            <div className="mt-2.5 rounded-lg bg-muted/60 px-2.5 py-2 text-xs">
              <p className="flex items-center gap-1.5 font-medium">
                <span className={cn("size-1.5 rounded-full", DOT[room.status])} />
                {t(room.status)}
                <span className="font-normal text-muted-foreground">· {ago(room.updated_at)}</span>
              </p>
              {room.activity && !away ? <p className="mt-1 line-clamp-3 text-muted-foreground">{roomActivity(room.activity)}</p> : null}
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <UsersIcon className="size-3.5" />
                {t("{count} in the room", { count: String(room.people) })}
              </span>
              {outside ? (
                <Button size="xs" variant={room.entry === "asked" ? "outline" : "default"} disabled={room.entry === "asked"} onClick={onAskIn}>
                  <LockIcon /> {room.entry === "asked" ? t("Request sent") : t("Ask to join")}
                </Button>
              ) : (
              <Button size="xs" disabled={way.kind === "away"} onClick={onOpen}>
                {way.kind === "away" ? t("The host is offline") : t("Open")}
              </Button>
              )}
            </div>
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

export interface ChannelBlockProps {
  channel: HubChannel;
  topics: Topic[];
  rooms: SharedRoom[] | undefined;
  me: string;
  manages: boolean;
  chatAt: { channel: string; topic: string | null } | null;
  unread: Record<string, boolean>;
  folded: (key: string) => boolean;
  onFold: (key: string) => void;
  /** Each room's state, as everything shows it (ADR 0040). */
  stateOf: (room: SharedRoom) => RoomState;
  onChannel: (channel: string) => void;
  onTopic: (channel: string, topic: string) => void;
  /** Asks into private rooms not answered yet, to show the owner how many wait. */
  entries: RoomEntryRequest[];
  onNew: (channel: string) => void;
  /** Shows a session this computer already has in the channel. */
  onShare: (channel: string) => void;
  onAsk: (ask: HubAsk) => void;
  onContext: (channel: string | null) => void;
  /** For the sessions under the channel. */
  tree: ChannelTreeProps;
}

/** What the sessions under a channel need from the sidebar. */
export interface ChannelTreeProps {
  members: OrgMember[];
  /** The rooms this person is in as a visitor. */
  joined: ReadonlySet<string>;
  active: string | null;
  nameOf: (account: string) => string;
  wayIn: (room: SharedRoom) => WayIn;
  onOpen: (room: SharedRoom) => void;
  onLeave: (room: string) => void;
  onRemoveRoom: (channel: string, room: string) => void;
  refresh: () => void;
}

/** A tree's branch: a rounded elbow into the row, and the line on down to the next one. */
function Branch({ last, children }: { last: boolean; children: ReactNode }) {
  return (
    <div className="relative ps-3.5">
      <span aria-hidden className="absolute start-0 top-0 h-3.5 w-2.5 rounded-es-md border-s border-b border-sidebar-border phone:h-5.5" />
      {last ? null : <span aria-hidden className="absolute start-0 top-3.5 bottom-0 border-s border-sidebar-border phone:top-5.5" />}
      {children}
    </div>
  );
}

/**
 * Others' sessions in a channel, under its line: a person with one shows it straight under the channel,
 * with their face; a person with more gets a line of their own that folds, shut at first, their
 * sessions on branches below it. People and sessions keep the order they came in.
 */
function ChannelTree({ channel, rooms, me, manages, entries, stateOf, folded, onFold, onAsk, tree }: { channel: HubChannel; rooms: SharedRoom[]; me: string; manages: boolean; entries: RoomEntryRequest[]; stateOf: (room: SharedRoom) => RoomState; folded: (key: string) => boolean; onFold: (key: string) => void; onAsk: (ask: HubAsk) => void; tree: ChannelTreeProps }) {
  const { joined, active, nameOf, wayIn, onOpen } = tree;
  const door = useRoomDoor({ members: tree.members, entries, me, nameOf, refresh: tree.refresh });
  const people = new Map<string, SharedRoom[]>();
  for (const room of rooms) people.set(room.owner_account_id, [...(people.get(room.owner_account_id) ?? []), room]);
  const row = (room: SharedRoom, face: boolean) => {
    const state = stateOf(room);
    const way = wayIn(room);
    const outside = room.entry === "none" || room.entry === "asked";
    return (
      <RoomMenu room={room} me={me} manages={manages} joined={joined} entries={entries} onAsk={onAsk} onPeople={door.people} onVisibility={door.setVisibility} onLeave={tree.onLeave} onRemoveRoom={tree.onRemoveRoom}>
        <RoomPreview room={room} ownerName={nameOf(room.owner_account_id)} repo={room.repo ?? null} way={way} onOpen={() => onOpen(room)} onAskIn={() => door.askIn(room)}>
          <button
            type="button"
            data-nav
            data-active={active === room.id || undefined}
            disabled={outside ? room.entry === "asked" : way.kind === "away"}
            onClick={() => (outside ? door.askIn(room) : onOpen(room))}
            className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md ps-1.5 pe-7 text-start text-sm text-sidebar-foreground/80 phone:pe-10 hover:bg-sidebar-row-hover disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent data-active:bg-sidebar-row-selected data-active:text-sidebar-foreground phone:h-11 phone:text-base"
          >
            {face ? (
              <span className="relative flex shrink-0">
                <PersonAvatar profile={undefined} account={room.owner_account_id} name={nameOf(room.owner_account_id) || undefined} size={18} />
                <StateDot state={state} className="absolute -end-0.5 -bottom-0.5 ring-2 ring-sidebar" />
              </span>
            ) : (
              <StateDot state={state} className="mx-[5px]" />
            )}
            <span className={cn("name-fade min-w-0 flex-1", (state === "done" || state === "waiting") && "font-medium text-sidebar-foreground")}>{room.title ?? t("New session")}</span>
            {room.visibility !== "open" ? <LockIcon className="size-3 shrink-0 text-sidebar-muted-foreground" aria-label={t("Private")} /> : null}
            {joined.has(room.id) ? <span className="shrink-0 text-2xs text-info group-hover/row:invisible group-has-[[data-popup-open]]/row:invisible">{t("you're in")}</span> : null}
          </button>
        </RoomPreview>
      </RoomMenu>
    );
  };
  const groups = [...people];
  return (
    <div className="ms-[0.95rem]">
      {groups.map(([account, list], index) => {
        const last = index === groups.length - 1;
        if (list.length === 1) return <Branch key={list[0]!.id} last={last}>{row(list[0]!, true)}</Branch>;
        // Kept as opened: a person's group starts shut, so a busy channel stays short.
        const key = `open:${channel.id}:${account}`;
        const open = folded(key);
        const best = list.map(stateOf).reduce<RoomState>((top, state) => (STATE_ORDER[state] < STATE_ORDER[top] ? state : top), "offline");
        // A shut group still shows the rooms this person is in or looking at, so those are never out of reach.
        const kids = open ? list : list.filter((room) => joined.has(room.id) || room.id === active);
        return (
          <Branch key={account} last={last}>
            <button type="button" aria-expanded={open} onClick={() => onFold(key)} className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md ps-1.5 pe-1.5 text-start text-sm text-sidebar-foreground/80 hover:bg-sidebar-row-hover phone:h-11 phone:text-base">
              <PersonAvatar profile={undefined} account={account} name={nameOf(account) || undefined} size={18} />
              <span className="min-w-0 flex-1 truncate">{nameOf(account)}</span>
              {open ? null : <StateDot state={best} />}
              <span className="text-2xs tabular-nums text-sidebar-muted-foreground">{list.length}</span>
              <ChevronRightIcon className={cn("size-3.5 shrink-0 text-sidebar-muted-foreground transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
            </button>
            {kids.length > 0 ? (
              <div className="ms-[0.55rem]">
                {kids.map((room, at) => (
                  <Branch key={room.id} last={at === kids.length - 1}>
                    {row(room, false)}
                  </Branch>
                ))}
              </div>
            ) : null}
          </Branch>
        );
      })}
      {door.view}
    </div>
  );
}

/** What can be done to a room: its skills, who sees it, leaving it, taking it off the channel. Shown to who may. */
/** A room's row with its actions: from the "…" on hover, or a right click anywhere on the row. */
/** What only a room's owner does to it: its skills, who may join, who sees it. In each place its row is. */
export function OwnerItems({ room, waiting, onAsk, onPeople, onVisibility }: { room: SharedRoom; waiting: number; onAsk: (ask: HubAsk) => void; onPeople: (room: SharedRoom) => void; onVisibility: (room: SharedRoom, visibility: RoomVisibility) => void }) {
  return (
    <>
      <MenuItem onClick={() => onAsk({ kind: "skills", at: { level: "room", room, may: true } })}>
        <BookMarkedIcon /> {t("Skills")}
      </MenuItem>
      {room.visibility !== "open" ? (
        <MenuItem onClick={() => onPeople(room)}>
          <UsersIcon /> {t("Who may join")}
          {waiting > 0 ? <span className="ms-auto rounded-full bg-attention px-1.5 text-[0.65rem] font-semibold text-attention-contrast">{waiting}</span> : null}
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuGroup>
      <MenuGroupLabel>{t("Who sees it")}</MenuGroupLabel>
      {(["open", "private", "hidden"] as const).map((level) => (
        <MenuItem key={level} onClick={() => level !== room.visibility && onVisibility(room, level)}>
          {level === "open" ? <LockOpenIcon /> : level === "private" ? <LockIcon /> : <EyeOffIcon />}
          <span className="flex flex-col">
            <span>{level === "open" ? t("Everyone in the channel") : level === "private" ? t("Listed, join on request") : t("Hidden")}</span>
            <span className="text-2xs text-muted-foreground">{level === "open" ? t("Anyone here can open it") : level === "private" ? t("Others see it and ask to join") : t("Only people you add know it exists")}</span>
          </span>
          {room.visibility === level ? <CheckIcon className="ms-auto" /> : null}
        </MenuItem>
      ))}
      </MenuGroup>
    </>
  );
}

export function RoomMenu({ room, me, manages, joined, entries, onAsk, onPeople, onVisibility, onLeave, onRemoveRoom, children }: {
  children: ReactNode;
  room: SharedRoom;
  me: string;
  manages: boolean;
  joined: ReadonlySet<string>;
  entries: RoomEntryRequest[];
  onAsk: (ask: HubAsk) => void;
  onPeople: (room: SharedRoom) => void;
  onVisibility: (room: SharedRoom, visibility: RoomVisibility) => void;
  onLeave: (room: string) => void;
  onRemoveRoom: (channel: string, room: string) => void;
}) {
  const waiting = room.entry === "owner" ? entries.filter((entry) => entry.room_id === room.id && entry.account_id !== me).length : 0;
  const at = useMenuAt();
  // A room someone joined from here is still theirs to manage: leaving it only drops it on this computer.
  const may = joined.has(room.id) || room.owner_account_id === me || manages;
  return (
    <div className="group/row relative" onContextMenu={may ? at.onContextMenu : undefined}>
        {children}
        {may ? (
          <Menu {...at.root}>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="absolute end-1.5 top-1/2 -translate-y-1/2 opacity-0 phone:end-0.5 phone:size-9 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100" />} aria-label={t("Room actions")}>
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align={at.anchor ? "start" : "end"} anchor={at.anchor} className={room.owner_account_id === me || manages ? "min-w-64" : "min-w-48"}>
              {room.entry === "owner" ? (
                <>
                  <OwnerItems room={room} waiting={waiting} onAsk={onAsk} onPeople={onPeople} onVisibility={onVisibility} />
                  <MenuSeparator />
                </>
              ) : null}
              {joined.has(room.id) ? (
                <MenuItem variant="destructive" onClick={() => onLeave(room.id)}>
                  <DoorOpenIcon /> {t("Leave and forget")}
                </MenuItem>
              ) : null}
              {room.owner_account_id === me || manages ? (
              <MenuItem variant="destructive" onClick={() => onRemoveRoom(room.channel_id, room.id)}>
                <XIcon /> {t("Remove from channel")}
              </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
    </div>
  );
}

export function ChannelBlock({ channel, topics, rooms, me, manages, chatAt, unread, folded, onFold, stateOf, onChannel, onTopic, entries, onNew, onShare, onAsk, onContext, tree }: ChannelBlockProps) {
  const live = topics.filter((topic) => topic.archived_at == null);
  const theirs = [...(rooms ?? [])].filter((room) => room.owner_account_id !== me).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const foldable = live.length > 0 || theirs.length > 0;
  const at = useMenuAt();
  const open = foldable && !folded(`ch:${channel.id}`);
  const shownTopics = live.slice(0, TOPICS_SHOWN);
  // The channel's line tells its rooms in a few marks; the rooms themselves are on its page.
  const states = (rooms ?? []).map(stateOf);
  const busy = states.filter((state) => state === "running").length;
  const news = states.filter((state) => state === "waiting" || state === "done").length;
  // Asks into this person's private rooms here: shown even when the channel is folded.
  const asking = entries.filter((entry) => entry.channel_id === channel.id && entry.account_id !== me && rooms?.some((room) => room.id === entry.room_id && room.entry === "owner")).length;
  const channelUnread = unread[channel.id] || live.some((topic) => unread[`t:${topic.id}`]);
  // The channel's row also stands for unread discussions that have no row of their own now.
  const listed = open && !folded(`t:${channel.id}`) ? shownTopics : [];
  const jumpHere = unread[channel.id] || live.some((topic) => unread[`t:${topic.id}`] && !listed.includes(topic));
  return (
    <div className="mb-1.5">
      <div id={`channel-${channel.id}`} tabIndex={-1} data-active={(chatAt?.channel === channel.id && chatAt.topic === null) || undefined} onContextMenu={at.onContextMenu} className="group/channel relative flex h-8 items-center gap-1 phone:h-12 phone:text-base rounded-lg ps-1 pe-1 text-sm text-sidebar-muted-foreground outline-none hover:bg-foreground/5 hover:text-sidebar-foreground focus:bg-foreground/10 focus:text-sidebar-foreground data-active:bg-foreground/10 data-active:text-sidebar-foreground">
        {unread[channel.id] ? <span aria-hidden className="absolute -start-2 top-1/2 h-2 w-1 -translate-y-1/2 rounded-e-full bg-foreground" /> : null}
        {foldable ? (
          <button type="button" aria-expanded={open} aria-label={open ? t("Fold #{channel}", { channel: channel.name }) : t("Unfold #{channel}", { channel: channel.name })} title={open ? t("Fold #{channel}", { channel: channel.name }) : t("Unfold #{channel}", { channel: channel.name })} onClick={() => onFold(`ch:${channel.id}`)} className="group/fold relative flex size-6 phone:size-9 shrink-0 items-center justify-center rounded-md outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring">
            <HashIcon className="size-4 transition-opacity group-hover/channel:opacity-0 group-focus-visible/fold:opacity-0" />
            <ChevronRightIcon className={cn("absolute size-3.5 opacity-0 transition-[transform,opacity] group-hover/channel:opacity-100 group-focus-visible/fold:opacity-100 motion-reduce:transition-none", open && "rotate-90")} />
          </button>
        ) : (
          <span aria-hidden className="flex size-6 phone:size-9 shrink-0 items-center justify-center">
            <HashIcon className="size-4" />
          </span>
        )}
        <button type="button" data-nav data-unread={jumpHere || undefined} onClick={() => onChannel(channel.id)} className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch group-hover/channel:pe-12 text-left outline-none focus-visible:underline" title={channel.description ?? channel.name}>
          <span className={cn("min-w-0 flex-1 truncate font-semibold", channelUnread && "text-sidebar-foreground")}>{channel.name}</span>
          {asking > 0 ? (
            <span className="shrink-0 rounded-full bg-attention px-1.5 text-[0.65rem] font-semibold text-attention-contrast tabular-nums" title={t("{count} asking to join", { count: String(asking) })}>
              {asking}
            </span>
          ) : null}
          <span className="flex shrink-0 items-center gap-1.5 text-2xs font-normal tabular-nums text-sidebar-muted-foreground group-hover/channel:hidden">
            {busy > 0 ? (
              <span className="flex items-center gap-1" title={t("{count} {count:session|sessions} at work", { count: busy })}>
                <span className="size-1.5 rounded-full bg-success" />
                {busy}
              </span>
            ) : null}
            {news > 0 ? (
              <span className="rounded-full bg-foreground/10 px-1.5 text-[0.65rem] font-semibold text-sidebar-foreground" title={t("{count} new in sessions", { count: news })}>
                {news}
              </span>
            ) : null}
            {!open && live.length > 0 ? <span className="flex items-center gap-0.5" title={t("Discussions")}><MessagesSquareIcon className="size-3" />{live.length}</span> : null}
          </span>
        </button>
        {/* Over the row's end, in place of its marks while the pointer is on it: they take no room of their own. */}
        <div className="absolute end-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 group-hover/channel:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:static pointer-coarse:translate-y-0 pointer-coarse:opacity-100">
        {shell().can.host ? (
          <Button size="icon-xs" variant="ghost" title={t("New session here")} aria-label={t("New session here")} onClick={() => onNew(channel.id)}>
            <PlusIcon />
          </Button>
        ) : null}
        <Menu {...at.root}>
          <MenuTrigger render={<Button size="icon-xs" variant="ghost" />} aria-label={t("Channel actions")}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align={at.anchor ? "start" : "end"} anchor={at.anchor} className="min-w-48">
            {shell().can.host ? (
              <MenuItem onClick={() => onShare(channel.id)}>
                <SquareTerminalIcon /> {t("Share an existing session…")}
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => onContext(channel.id)}>
              <BookOpenIcon /> {t("Channel pages")}
            </MenuItem>
            <MenuItem onClick={() => onAsk({ kind: "channel-connectors", channel, may: manages || channel.created_by === me })}>
              <PlugIcon /> {t("Connectors")}
            </MenuItem>
            <MenuItem onClick={() => onAsk({ kind: "skills", at: { level: "channel", channel, may: manages || channel.created_by === me } })}>
              <BookMarkedIcon /> {t("Skills")}
            </MenuItem>
            {manages ? (
              <>
                <MenuItem onClick={() => onAsk({ kind: "rename-channel", channel: channel.id, name: channel.name })}>
                  <PencilIcon /> {t("Rename channel")}
                </MenuItem>
                <MenuItem variant="destructive" onClick={() => onAsk({ kind: "archive-channel", channel: channel.id, name: channel.name })}>
                  <ArchiveIcon /> {t("Archive channel")}
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
        </div>
      </div>
      {open && theirs.length > 0 ? <ChannelTree channel={channel} rooms={theirs} me={me} manages={manages} entries={entries} stateOf={stateOf} folded={folded} onFold={onFold} onAsk={onAsk} tree={tree} /> : null}
      {open && live.length > 0 ? (
        // The line on the left ties everything below to its channel.
        <div className="ms-[0.95rem] flex flex-col gap-0.5 border-s border-sidebar-border/50 ps-1.5">
          {live.length > 0 ? (
            <Group id={`topics-${channel.id}`} label={t("Discussions")} count={live.length} folded={folded(`t:${channel.id}`)} onToggle={() => onFold(`t:${channel.id}`)}>
              {shownTopics.map((topic) => (
                <button
                  key={topic.id}
                  type="button"
                  data-nav
                  data-unread={unread[`t:${topic.id}`] || undefined}
                  data-active={chatAt?.topic === topic.id || undefined}
                  onClick={() => onTopic(channel.id, topic.id)}
                  className="flex h-7 w-full min-w-0 items-center gap-2 phone:h-11 phone:text-base rounded-md ps-2 pe-2 text-left text-sm text-sidebar-foreground/75 hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:text-sidebar-foreground"
                >
                  <MessagesSquareIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
                  <span className={cn("min-w-0 flex-1 truncate", unread[`t:${topic.id}`] && "font-semibold text-sidebar-foreground")}>{topic.title}</span>
                  {topic.message_count > 0 ? <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground">{topic.message_count}</span> : null}
                </button>
              ))}
              {live.length > TOPICS_SHOWN ? (
                <button type="button" onClick={() => onChannel(channel.id)} className="h-6 rounded-md ps-2 text-start text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground">
                  {t("All {count} discussions", { count: String(live.length) })}
                </button>
              ) : null}
            </Group>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
