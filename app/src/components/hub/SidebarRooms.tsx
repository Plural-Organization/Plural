// The top of an organization's sidebar (ADR 0040): what waits for this person, then the rooms they
// work in, their own first and the ones of others they are in after a thin line. The order of
// "in progress" is when a room came in, so an agent changing state moves its dot, never its row.
import { ArrowUpRightIcon, DoorOpenIcon, EllipsisIcon, LockIcon, PowerIcon, SquareTerminalIcon, Trash2Icon, XIcon } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuSeparator, useMenuAt } from "../ui/menu";
import type { ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { fitRooms, STATE_DOT, STATE_LABEL, type RoomState } from "~/lib/roomState";
import { PersonAvatar } from "./people";

export interface SidebarRoom {
  id: string;
  title: string;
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
  /** Stops hosting it, while it runs. */
  stop?: () => void;
  /** Deletes it. */
  remove?: () => void;
}

/** A room's state as a dot with a shape of its own, so it does not rest on color alone. */
export function StateDot({ state, className }: { state: RoomState; className?: string }) {
  return <span role="img" aria-label={t(STATE_LABEL[state])} title={t(STATE_LABEL[state])} className={cn("size-2 shrink-0 rounded-full", state === "waiting" && "rounded-[2px]", STATE_DOT[state], className)} />;
}

function Row({ room, active }: { room: SidebarRoom; active: boolean }) {
  const at = useMenuAt();
  return (
    <div className="group/row relative" onContextMenu={at.onContextMenu}>
      {/* Right click: what the row's own controls do, at the pointer. */}
      <Menu {...at.root}>
        <MenuPopup align="start" anchor={at.anchor} className="min-w-44">
          <MenuItem onClick={room.open}>
            <ArrowUpRightIcon /> {t("Open the session")}
          </MenuItem>
          {room.stop ? (
            <MenuItem onClick={room.stop}>
              <PowerIcon /> {t("Stop hosting")}
            </MenuItem>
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
      <button
        type="button"
        data-nav
        data-unread={room.state === "waiting" || room.state === "done" || undefined}
        data-active={active || undefined}
        onClick={room.open}
        title={[room.title, room.channel ? `#${room.channel}` : null, room.owner?.name].filter(Boolean).join(" · ")}
        className={cn(
          "flex w-full min-w-0 gap-2.5 rounded-md py-1 ps-2 pe-2 text-left text-sm text-sidebar-foreground/85 hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:text-sidebar-foreground phone:min-h-11 phone:text-base",
          room.note === null ? "min-h-8 items-center" : "items-start",
          (room.close || room.stop || room.remove) && "pe-7",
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
          <span className="flex items-center gap-1">
            <span className={cn("min-w-0 truncate", (room.state === "done" || room.state === "waiting") && "font-medium text-sidebar-foreground")}>{room.title}</span>
            {room.local ? <LockIcon className="size-3 shrink-0 text-sidebar-muted-foreground" aria-label={t("Stays on this computer")} /> : null}
          </span>
          {room.note !== null ? <span className={cn("block truncate text-2xs", room.state === "running" ? "text-success" : room.state === "waiting" ? "text-warning" : "text-sidebar-muted-foreground")}>{room.note}</span> : null}
        </span>
      </button>
      {room.close ? (
        <button type="button" onClick={room.close} title={t("Leave and forget")} aria-label={t("Leave and forget")} className="absolute end-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-sidebar-muted-foreground opacity-0 hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          <XIcon className="size-3.5" />
        </button>
      ) : room.stop || room.remove ? (
        <button type="button" onClick={(event) => at.onContextMenu(event)} title={t("Session actions")} aria-label={t("Session actions")} className="absolute end-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-sidebar-muted-foreground opacity-0 hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          <EllipsisIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function Heading({ children, tone, action }: { children: ReactNode; tone?: "warning"; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 px-2.5 pt-3 pb-1">
      <p className={cn("flex flex-1 items-center gap-1.5 text-xs font-medium", tone === "warning" ? "text-warning" : "text-sidebar-muted-foreground")}>{children}</p>
      {action}
    </div>
  );
}

const WAITING_SHOWN = 5;
const IN_PROGRESS_SHOWN = 12;


export function SidebarRooms({ waiting, mine, others, active, onMore }: {
  /** Rooms waiting for this person, the oldest wait first. */
  waiting: SidebarRoom[];
  /** This person's own rooms, in the order they came in. */
  mine: SidebarRoom[];
  /** Rooms of others this person is in, in the order they came in. */
  others: SidebarRoom[];
  active: string | null;
  /** Opens mission control, for what does not fit here. */
  onMore: () => void;
}) {
  const [shownMine, shownOthers] = fitRooms(mine, others, IN_PROGRESS_SHOWN, active);
  const hidden = mine.length + others.length - shownMine.length - shownOthers.length;
  const more = (count: number) => (
    <button type="button" onClick={onMore} className="h-7 w-full rounded-md ps-2 text-start text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground phone:h-11">
      {t("{count} more", { count: String(count) })}
    </button>
  );
  return (
    <>
      {waiting.length > 0 ? (
        <section aria-labelledby="rooms-waiting" className="mb-1">
          <Heading tone="warning">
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
      {mine.length + others.length > 0 ? (
        <section aria-labelledby="rooms-in-progress" className="mb-1">
          <Heading>
            <span id="rooms-in-progress">{t("In progress")}</span>
          </Heading>
          <div className="flex flex-col gap-px">
            {shownMine.map((room) => (
              <Row key={room.id} room={room} active={active === room.id} />
            ))}
            {shownMine.length > 0 && shownOthers.length > 0 ? <div role="separator" className="mx-2 my-1 border-t border-sidebar-border/70" /> : null}
            {shownOthers.map((room) => (
              <Row key={room.id} room={room} active={active === room.id} />
            ))}
            {hidden > 0 ? more(hidden) : null}
          </div>
        </section>
      ) : null}
    </>
  );
}
