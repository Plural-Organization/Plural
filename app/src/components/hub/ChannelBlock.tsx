// A channel in the organization's list: its discussions and its sessions, each a group of its own
// under the channel's line, so it is plain what belongs where. Every level folds, and what is
// folded is remembered on this computer. A session shows what its agent does, and more on hover.
import { PreviewCard } from "@base-ui/react/preview-card";
import { ArchiveIcon, BookMarkedIcon, BookOpenIcon, CheckIcon, ChevronRightIcon, DoorOpenIcon, EllipsisIcon, EyeOffIcon, HashIcon, LockIcon, LockOpenIcon, MessagesSquareIcon, PencilIcon, PlugIcon, PlusIcon, SquareTerminalIcon, UsersIcon, XIcon } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import type { HubChannel, RoomEntryRequest, RoomVisibility, SharedRoom, Topic } from "@plural/client";
import { lang, t } from "~/i18n";
import { cn } from "~/lib/utils";
import { orderRooms } from "~/lib/roomOrder";
import type { WayIn } from "~/state/hub";
import { Avatar } from "../chat/Timeline";
import { shell } from "~/platform";
import type { HubAsk } from "../HubDialogs";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

const FOLDED = "plural.sidebar.folded";
const TOPICS_SHOWN = 6;

const DOT: Record<SharedRoom["status"], string> = {
  running: "bg-success animate-status-pulse",
  waiting: "bg-warning",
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
function RoomPreview({ room, ownerName, repo, way, onOpen, onAskIn, children }: { room: SharedRoom; ownerName: string; repo: string | null; way: WayIn; onOpen: () => void; onAskIn: () => void; children: ReactNode }) {
  const outside = room.entry === "none" || room.entry === "asked";
  const away = way.kind === "away" || room.status === "offline";
  return (
    <PreviewCard.Root>
      <PreviewCard.Trigger render={<div />} delay={450} closeDelay={120}>
        {children}
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner side="right" align="start" sideOffset={10} className="z-50">
          <PreviewCard.Popup className="w-72 origin-(--transform-origin) rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <div className="flex items-start gap-2.5">
              <span className="relative shrink-0">
                <Avatar name={ownerName || room.owner_account_id} className="block size-9" />
                <span className={cn("absolute -end-0.5 -bottom-0.5 size-3 rounded-full border-2 border-popover", DOT[room.status])} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{room.title ?? t("New session")}</p>
                <p className="truncate text-xs text-muted-foreground">{[ownerName, repo].filter(Boolean).join(" · ")}</p>
              </div>
            </div>
            <div className="mt-2.5 rounded-lg bg-muted/60 px-2.5 py-2 text-xs">
              <p className="flex items-center gap-1.5 font-medium">
                <span className={cn("size-1.5 rounded-full", DOT[room.status])} />
                {t(room.status)}
                <span className="font-normal text-muted-foreground">· {ago(room.updated_at)}</span>
              </p>
              {room.activity && !away ? <p className="mt-1 line-clamp-3 text-muted-foreground">{room.activity}</p> : null}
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
  active: string | null;
  chatAt: { channel: string; topic: string | null } | null;
  unread: Record<string, boolean>;
  joined: ReadonlySet<string>;
  folded: (key: string) => boolean;
  onFold: (key: string) => void;
  ownerName: (account: string) => string;
  wayIn: (room: SharedRoom) => WayIn;
  onChannel: (channel: string) => void;
  onTopic: (channel: string, topic: string) => void;
  onOpen: (channel: string, room: SharedRoom) => void;
  /** Asks into private rooms not answered yet, to show the owner how many wait. */
  entries: RoomEntryRequest[];
  onAskIn: (room: SharedRoom) => void;
  onPeople: (room: SharedRoom) => void;
  onVisibility: (room: SharedRoom, visibility: RoomVisibility) => void;
  onLeave: (room: string) => void;
  onRemoveRoom: (channel: string, room: string) => void;
  onNew: (channel: string) => void;
  /** Shows a session this computer already has in the channel. */
  onShare: (channel: string) => void;
  onAsk: (ask: HubAsk) => void;
  onContext: (channel: string | null) => void;
}

export function ChannelBlock({ channel, topics, rooms, me, manages, active, chatAt, unread, joined, folded, onFold, ownerName, wayIn, onChannel, onTopic, onOpen, entries, onAskIn, onPeople, onVisibility, onLeave, onRemoveRoom, onNew, onShare, onAsk, onContext }: ChannelBlockProps) {
  const open = !folded(`ch:${channel.id}`);
  const [offlineShown, setOfflineShown] = useState(false);
  const live = topics.filter((topic) => topic.archived_at == null);
  const shownTopics = live.slice(0, TOPICS_SHOWN);
  const busy = rooms?.filter((room) => room.status === "running" || room.status === "waiting").length ?? 0;
  // Asks into this person's private rooms here: shown even when the channel is folded.
  const asking = entries.filter((entry) => entry.channel_id === channel.id && entry.account_id !== me && rooms?.some((room) => room.id === entry.room_id && room.entry === "owner")).length;
  const channelUnread = unread[channel.id] || live.some((topic) => unread[`t:${topic.id}`]);
  // The channel's row also stands for unread discussions that have no row of their own now.
  const listed = open && !folded(`t:${channel.id}`) ? shownTopics : [];
  const jumpHere = unread[channel.id] || live.some((topic) => unread[`t:${topic.id}`] && !listed.includes(topic));
  const asksInto = (room: SharedRoom) => (room.entry === "owner" ? entries.filter((entry) => entry.room_id === room.id && entry.account_id !== me).length : 0);
  const away = (room: SharedRoom) => wayIn(room).kind === "away" || room.status === "offline";
  const ordered = orderRooms(rooms ?? [], { needsMe: (room) => asksInto(room) > 0 || (room.owner_account_id === me && room.status === "waiting"), away, keep: active });
  const row = (room: SharedRoom) => {
    const way = wayIn(room);
    const mine = room.owner_account_id === me;
    const name = mine ? t("You") : ownerName(room.owner_account_id);
    const gone = away(room);
    const outside = room.entry === "none" || room.entry === "asked";
    const waiting = asksInto(room);
    // A second line only when there is something to say: what holds the person out, what the agent
    // does, or whose session it is when it is not theirs.
    const note =
      room.entry === "asked" ? t("Request sent, waiting for {owner}", { owner: name })
      : room.entry === "none" ? t("Private · ask to join")
      : room.activity && !gone ? room.activity
      : mine ? (room.status === "waiting" && !gone ? t("Waits for your answer") : null)
      : [name, room.repo].filter(Boolean).join(" · ");
    return (
      <div key={room.id} className="group/row relative">
        <RoomPreview room={room} ownerName={name} repo={room.repo ?? null} way={way} onOpen={() => onOpen(channel.id, room)} onAskIn={() => onAskIn(room)}>
          <button
            type="button"
            data-nav
            data-active={active === room.id || undefined}
            disabled={outside ? room.entry === "asked" : way.kind === "away"}
            onClick={() => (outside ? onAskIn(room) : onOpen(channel.id, room))}
            className={cn("flex w-full min-w-0 gap-2 phone:min-h-11 phone:py-2.5 phone:text-base pointer-coarse:pe-10 rounded-md py-1 ps-2 pe-2 text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover disabled:cursor-default disabled:text-sidebar-muted-foreground disabled:hover:bg-transparent data-active:bg-sidebar-row-selected data-active:text-sidebar-foreground", note === null ? "min-h-8 items-center" : "items-start")}
          >
            <span className={cn("relative shrink-0", note !== null && "mt-0.5")}>
              <Avatar name={name || room.owner_account_id} className={cn("block size-5", gone && "opacity-50 grayscale")} />
              <span className={cn("absolute -end-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-sidebar", gone ? "bg-muted-foreground/40" : DOT[room.status])} title={t(room.status)} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate">{room.title ?? t("New session")}</span>
                {room.visibility === "private" ? <LockIcon className="size-3 shrink-0 text-sidebar-muted-foreground" aria-label={t("Private")} /> : room.visibility === "hidden" ? <EyeOffIcon className="size-3 shrink-0 text-sidebar-muted-foreground" aria-label={t("Hidden")} /> : null}
                {waiting > 0 ? (
                  <span className="shrink-0 rounded-full bg-warning px-1.5 text-[0.65rem] font-semibold text-warning-foreground tabular-nums" title={t("{count} asking to join", { count: String(waiting) })}>
                    {waiting}
                  </span>
                ) : null}
                {room.people > 1 && !gone ? (
                  <span className="flex shrink-0 items-center gap-0.5 text-2xs tabular-nums text-sidebar-muted-foreground" title={t("{count} in the room", { count: String(room.people) })}>
                    <UsersIcon className="size-3" />
                    {room.people}
                  </span>
                ) : null}
              </span>
              {note === null ? null : (
                <span className={cn("block truncate text-2xs", room.status === "running" && !gone ? "text-success" : room.status === "waiting" && !gone ? "text-warning" : "text-sidebar-muted-foreground")}>{note}</span>
              )}
            </span>
          </button>
        </RoomPreview>
        {joined.has(room.id) ? (
          <Menu>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="absolute end-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100" />} aria-label={t("Room actions")}>
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end" className="min-w-48">
              <MenuItem variant="destructive" onClick={() => onLeave(room.id)}>
                <DoorOpenIcon /> {t("Leave and forget")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : room.owner_account_id === me || manages ? (
          <Menu>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="absolute end-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100" />} aria-label={t("Room actions")}>
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end" className="min-w-64">
              {room.entry === "owner" ? (
                <>
                  <MenuItem onClick={() => onAsk({ kind: "skills", at: { level: "room", room, may: true } })}>
                    <BookMarkedIcon /> {t("Skills")}
                  </MenuItem>
                  {room.visibility !== "open" ? (
                    <MenuItem onClick={() => onPeople(room)}>
                      <UsersIcon /> {t("Who may join")}
                      {waiting > 0 ? <span className="ms-auto rounded-full bg-warning px-1.5 text-[0.65rem] font-semibold text-warning-foreground">{waiting}</span> : null}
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
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem variant="destructive" onClick={() => onRemoveRoom(room.channel_id, room.id)}>
                <XIcon /> {t("Remove from channel")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
    );
  };
  const sessions = (
    <>
      {ordered.shown.map(row)}
      {offlineShown ? ordered.offline.map(row) : null}
      {ordered.offline.length > 0 ? (
        <button type="button" aria-expanded={offlineShown} onClick={() => setOfflineShown((shown) => !shown)} className="h-7 rounded-md ps-2 text-start text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground phone:h-11">
          {offlineShown ? t("Hide offline") : t("{count} more offline", { count: String(ordered.offline.length) })}
        </button>
      ) : null}
    </>
  );
  return (
    <div className="mb-1.5">
      <div id={`channel-${channel.id}`} tabIndex={-1} data-active={(chatAt?.channel === channel.id && chatAt.topic === null) || undefined} className="group/channel relative flex h-8 items-center gap-1 phone:h-12 phone:text-base rounded-lg ps-1 pe-1 text-sm text-sidebar-muted-foreground outline-none hover:bg-foreground/5 hover:text-sidebar-foreground focus:bg-foreground/10 focus:text-sidebar-foreground data-active:bg-foreground/10 data-active:text-sidebar-foreground">
        {unread[channel.id] ? <span aria-hidden className="absolute -start-2 top-1/2 h-2 w-1 -translate-y-1/2 rounded-e-full bg-foreground" /> : null}
        <button type="button" aria-expanded={open} aria-label={open ? t("Fold #{channel}", { channel: channel.name }) : t("Unfold #{channel}", { channel: channel.name })} title={open ? t("Fold #{channel}", { channel: channel.name }) : t("Unfold #{channel}", { channel: channel.name })} onClick={() => onFold(`ch:${channel.id}`)} className="group/fold relative flex size-6 phone:size-9 shrink-0 items-center justify-center rounded-md outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring">
          <HashIcon className="size-4 transition-opacity group-hover/channel:opacity-0 group-focus-visible/fold:opacity-0" />
          <ChevronRightIcon className={cn("absolute size-3.5 opacity-0 transition-[transform,opacity] group-hover/channel:opacity-100 group-focus-visible/fold:opacity-100 motion-reduce:transition-none", open && "rotate-90")} />
        </button>
        <button type="button" data-nav data-unread={jumpHere || undefined} onClick={() => onChannel(channel.id)} className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left outline-none focus-visible:underline" title={channel.description ?? channel.name}>
          <span className={cn("min-w-0 flex-1 truncate font-semibold", channelUnread && "text-sidebar-foreground")}>{channel.name}</span>
          {asking > 0 && !open ? (
            <span className="shrink-0 rounded-full bg-warning px-1.5 text-[0.65rem] font-semibold text-warning-foreground tabular-nums" title={t("{count} asking to join", { count: String(asking) })}>
              {asking}
            </span>
          ) : null}
          {!open && (live.length > 0 || (rooms?.length ?? 0) > 0) ? (
            <span className="flex shrink-0 items-center gap-1.5 text-2xs font-normal tabular-nums text-sidebar-muted-foreground group-hover/channel:hidden">
              {busy > 0 ? <span className="size-1.5 animate-status-pulse rounded-full bg-success" title={t("{count} sessions at work", { count: String(busy) })} /> : null}
              {live.length > 0 ? <span className="flex items-center gap-0.5" title={t("Discussions")}><MessagesSquareIcon className="size-3" />{live.length}</span> : null}
              {(rooms?.length ?? 0) > 0 ? <span className="flex items-center gap-0.5" title={t("Sessions")}><SquareTerminalIcon className="size-3" />{rooms!.length}</span> : null}
            </span>
          ) : null}
        </button>
        {shell().can.host ? (
          <Button size="icon-xs" variant="ghost" className="opacity-0 group-hover/channel:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" title={t("New session here")} aria-label={t("New session here")} onClick={() => onNew(channel.id)}>
            <PlusIcon />
          </Button>
        ) : null}
        <Menu>
          <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="opacity-0 group-hover/channel:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100" />} aria-label={t("Channel actions")}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end" className="min-w-48">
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
      {open ? (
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
          {(rooms?.length ?? 0) > 0 ? (
            // Labelled only where there is something to tell the sessions from.
            live.length > 0 ? (
              <Group id={`rooms-${channel.id}`} label={t("Sessions")} count={rooms?.length ?? 0} folded={folded(`r:${channel.id}`)} onToggle={() => onFold(`r:${channel.id}`)}>
                {sessions}
              </Group>
            ) : (
              <div className="flex flex-col gap-px pb-1">{sessions}</div>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
