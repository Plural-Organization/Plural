// The top of an organization's sidebar (ADR 0040): what waits for this person, then their own
// sessions, each marked shared with others in it now, shared with no one in it yet, or kept on this
// computer. Others' sessions sit under their channel. The order of one's own is when a room came in,
// so an agent changing state moves its dot, never its row.
import { ArrowUpRightIcon, DoorOpenIcon, EllipsisIcon, LockIcon, PlusIcon, PowerIcon, SquareTerminalIcon, Trash2Icon, UserIcon, UsersIcon, XIcon } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuSeparator, useMenuAt } from "../ui/menu";
import type { ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { fitRooms, STATE_DOT, STATE_LABEL, type RoomState } from "~/lib/roomState";
import { NameTip } from "../NameTip";
import { Button } from "../ui/button";
import { PersonAvatar } from "./people";

export interface SidebarRoom {
  id: string;
  title: string;
  /** The first prompt in one line and the folder, for a session this computer keeps: told on hover. */
  asked?: string | undefined;
  folder?: string | null | undefined;
  state: RoomState;
  /** What the agent does now, or what holds it, when there is something to say. */
  note: string | null;
  /** The owner, shown when the room is not this person's own. */
  owner: { account: string; name: string } | null;
  /** The channel it is listed in, for the hover title. */
  channel: string | null;
  open: () => void;
  /** Takes a room of someone else off the list (leaving it). */
  close?: () => void;
  /** A session only this computer knows (not shared to a channel). */
  local?: true;
  /** How many are connected to it now, for a room shared to a channel. */
  people?: number;
  /** Stops hosting it, while it runs. */
  stop?: () => void;
  /** Deletes it. */
  remove?: () => void;
  /** What its owner does to a room shared to a channel: who sees it, who may join, taking it off the channel. */
  manage?: ReactNode;
}

/** A room's state as a dot with a shape of its own, so it does not rest on color alone. */
export function StateDot({ state, className }: { state: RoomState; className?: string }) {
  // A working agent's dot breathes and a wait nods, so what moves on screen is what needs a look.
  return (
    <span role="img" aria-label={t(STATE_LABEL[state])} title={t(STATE_LABEL[state])} className={cn("relative size-2 shrink-0 rounded-full", state === "waiting" && "animate-room-nod rounded-[2px] motion-reduce:animate-none", STATE_DOT[state], className)}>
      {state === "running" ? <span aria-hidden className="absolute inset-0 animate-status-ping rounded-full bg-success motion-reduce:hidden" /> : null}
    </span>
  );
}

/** Whether others are in one's own session now, or it is shared with no one in it, or kept here. */
function Company({ room, hides }: { room: SidebarRoom; hides: boolean }) {
  const mark = room.local
    ? { icon: <LockIcon className="size-3" />, text: t("local"), title: t("Stays on this computer") }
    : room.people === undefined || room.people === 0
      ? null
      : room.people > 1
        ? { icon: <UsersIcon className="size-3" />, text: String(room.people), title: t("{count} in it now", { count: String(room.people) }) }
        : { icon: <UserIcon className="size-3" />, text: t("solo"), title: t("Shared, only you are in it now") };
  if (mark === null) return null;
  return (
    <span title={mark.title} className={cn("flex shrink-0 items-center gap-0.5 self-center text-2xs tabular-nums text-sidebar-muted-foreground", room.people !== undefined && room.people > 1 && "text-sidebar-foreground/80", hides && "group-hover/row:hidden group-focus-within/row:hidden")}>
      {mark.icon}
      {mark.text}
    </span>
  );
}

function Row({ room, active }: { room: SidebarRoom; active: boolean }) {
  const at = useMenuAt();
  const actions = Boolean(room.close || room.stop || room.remove || room.manage);
  return (
    <div className="group/row relative" onContextMenu={at.onContextMenu}>
      {/* Right click: what the row's own controls do, at the pointer. */}
      <Menu {...at.root}>
        <MenuPopup align="start" anchor={at.anchor} className={room.manage ? "min-w-64" : "min-w-44"}>
          <MenuItem onClick={room.open}>
            <ArrowUpRightIcon /> {t("Open the session")}
          </MenuItem>
          {room.stop ? (
            <MenuItem onClick={room.stop}>
              <PowerIcon /> {t("Stop hosting")}
            </MenuItem>
          ) : null}
          {room.manage ? (
            <>
              <MenuSeparator />
              {room.manage}
            </>
          ) : null}
          {room.close || room.remove ? <MenuSeparator /> : null}
          {room.close ? (
            <MenuItem variant="destructive" onClick={room.close}>
              <DoorOpenIcon /> {t("Leave and forget")}
            </MenuItem>
          ) : null}
          {room.remove ? (
            <MenuItem variant="destructive" onClick={room.remove}>
              <Trash2Icon /> {t("Delete for everyone…")}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      <NameTip title={room.title} asked={room.asked} channel={room.channel} folder={room.folder} owner={room.owner?.name}>
      <button
        type="button"
        data-nav
        data-unread={room.state === "waiting" || room.state === "done" || undefined}
        data-active={active || undefined}
        onClick={room.open}
        className={cn(
          "flex w-full min-w-0 gap-2.5 rounded-md py-1 ps-2 pe-2 text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:text-sidebar-foreground phone:min-h-11 phone:text-base",
          room.note === null ? "min-h-8 items-center" : "items-start",
          actions && "pe-7 phone:pe-10",
        )}
      >
        {/* Whose it is, and its state as a mark on the corner, as a person's presence is shown. */}
        <span className={cn("relative flex size-5 shrink-0 items-center justify-center", room.note !== null && "mt-px")}>
          {room.owner !== null ? (
            <PersonAvatar profile={undefined} account={room.owner.account} name={room.owner.name} size={20} />
          ) : (
            <SquareTerminalIcon className="size-4 text-sidebar-muted-foreground" />
          )}
          <StateDot state={room.state} className="absolute -end-0.5 -bottom-0.5 ring-2 ring-sidebar" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("name-fade block min-w-0", (room.state === "done" || room.state === "waiting") && "font-medium text-sidebar-foreground")}>{room.title}</span>
          {room.note !== null ? <span className={cn("block truncate text-2xs", room.state === "running" ? "room-shimmer text-success" : room.state === "waiting" ? "text-attention" : "text-sidebar-muted-foreground")}>{room.note}</span> : null}
        </span>
        <Company room={room} hides={actions} />
      </button>
      </NameTip>
      {room.close ? (
        <button type="button" onClick={room.close} title={t("Leave and forget")} aria-label={t("Leave and forget")} className="absolute end-1 top-1/2 flex size-5 -translate-y-1/2 phone:end-0.5 phone:size-9 items-center justify-center rounded text-sidebar-muted-foreground opacity-0 hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          <XIcon className="size-3.5" />
        </button>
      ) : room.stop || room.remove || room.manage ? (
        <button type="button" onClick={(event) => at.onContextMenu(event)} title={t("Session actions")} aria-label={t("Session actions")} className="absolute end-1 top-1/2 flex size-5 -translate-y-1/2 phone:end-0.5 phone:size-9 items-center justify-center rounded text-sidebar-muted-foreground opacity-0 hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          <EllipsisIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function Heading({ children, tone, action }: { children: ReactNode; tone?: "attention"; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 px-2.5 pt-3 pb-1">
      <p className={cn("flex flex-1 items-center gap-1.5 text-xs font-medium", tone === "attention" ? "text-attention" : "text-sidebar-muted-foreground")}>{children}</p>
      {action}
    </div>
  );
}

const WAITING_SHOWN = 5;
const IN_PROGRESS_SHOWN = 12;


export function SidebarRooms({ waiting, mine, active, onMore, onNew }: {
  /** Rooms waiting for this person, the oldest wait first. */
  waiting: SidebarRoom[];
  /** This person's own rooms, in the order they came in. */
  mine: SidebarRoom[];
  active: string | null;
  /** Opens mission control, for what does not fit here. */
  onMore: () => void;
  /** Starts a session, where this app can host one. */
  onNew?: () => void;
}) {
  const [shownMine] = fitRooms(mine, [], IN_PROGRESS_SHOWN, active);
  const hidden = mine.length - shownMine.length;
  const more = (count: number) => (
    <button type="button" onClick={onMore} className="h-7 w-full rounded-md ps-2 text-start text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground phone:h-11">
      {t("{count} more", { count: String(count) })}
    </button>
  );
  return (
    <>
      {waiting.length > 0 ? (
        <section aria-labelledby="rooms-waiting" className="mb-1">
          <Heading tone="attention">
            <span id="rooms-waiting">{t("Waiting for you")}</span>
            <span className="tabular-nums">{waiting.length}</span>
          </Heading>
          <div className="flex flex-col gap-px">
            {waiting.slice(0, WAITING_SHOWN).map((room) => (
              <Row key={room.id} room={room} active={active === room.id} />
            ))}
            {waiting.length > WAITING_SHOWN ? more(waiting.length - WAITING_SHOWN) : null}
          </div>
        </section>
      ) : null}
      {mine.length > 0 ? (
        <section aria-labelledby="rooms-mine" className="mb-1">
          <Heading
            action={
              onNew ? (
                <Button size="icon-xs" variant="ghost" title={t("New session")} aria-label={t("New session")} onClick={onNew}>
                  <PlusIcon />
                </Button>
              ) : undefined
            }
          >
            <span id="rooms-mine">{t("My sessions")}</span>
          </Heading>
          <div className="flex flex-col gap-px">
            {shownMine.map((room) => (
              <Row key={room.id} room={room} active={active === room.id} />
            ))}
            {hidden > 0 ? more(hidden) : null}
          </div>
        </section>
      ) : null}
    </>
  );
}
