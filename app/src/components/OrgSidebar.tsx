// One organization: its channels, and under each the rooms shared there (ADR 0021, 0025).
import { ArchiveIcon, ChevronDownIcon, DoorOpenIcon, EllipsisIcon, HashIcon, PanelLeftCloseIcon, PencilIcon, PlusIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import type { OrganizationView, SharedRoom } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Avatar } from "./chat/Timeline";
import { reason } from "~/platform";
import type { Organized, Polled, WayIn } from "~/state/hub";
import type { HubAsk } from "./HubDialogs";
import { ResizeHandle } from "./ResizeHandle";
import { SidebarActions, type Mission } from "./SidebarActions";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Skeleton } from "./ui/skeleton";

const DOT: Record<SharedRoom["status"], string> = {
  running: "bg-success animate-status-pulse",
  waiting: "bg-warning",
  idle: "bg-success",
  offline: "bg-muted-foreground/40",
  archived: "bg-muted-foreground/40",
};

export function OrgSidebar({
  view,
  organization,
  active,
  joined,
  width,
  onWidth,
  onCollapse,
  wayIn,
  onOpen,
  onLeave,
  onNewChannel,
  onInvite,
  onShare,
  onAsk,
  onJoinLink,
  mission,
}: {
  view: OrganizationView;
  organization: Polled<Organized>;
  active: string | null;
  /** The rooms this person is in as a visitor, which they may leave. */
  joined: ReadonlySet<string>;
  width: number;
  onWidth: (width: number) => void;
  onCollapse: () => void;
  wayIn: (room: SharedRoom) => WayIn;
  onOpen: (channel: string, room: SharedRoom) => void;
  onLeave: (room: string) => void;
  onNewChannel: () => void;
  onInvite: () => void;
  onShare: (channel: string) => void;
  onAsk: (ask: HubAsk) => void;
  onJoinLink: () => void;
  mission: Mission;
}) {
  const manages = view.me.role === "owner" || view.me.role === "admin";
  const { data, error } = organization;
  const owner = (account: string) => data?.members.find((member) => member.account_id === account)?.name ?? "";
  return (
    <aside data-app-sidebar className="relative flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground" style={{ width }}>
      <ResizeHandle side="left" width={width} onWidth={onWidth} />
      <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b border-sidebar-border px-3">
        <div className="min-w-0 flex-1">
          <Menu>
            <MenuTrigger className="no-drag flex max-w-full items-center gap-1 rounded-md text-sm font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="truncate">{view.organization.name}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="start" className="min-w-48">
              <MenuItem onClick={() => onAsk({ kind: "members" })}>
                <UsersIcon /> {t("Members")}
              </MenuItem>
              {view.me.role === "owner" ? (
                <MenuItem onClick={() => onAsk({ kind: "edit-organization" })}>
                  <PencilIcon /> {t("Organization settings")}
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
        <div className="no-drag flex items-center">
          {manages ? (
            <Button size="icon-sm" variant="ghost" title={t("Invite people")} aria-label={t("Invite people")} onClick={onInvite}>
              <UserPlusIcon />
            </Button>
          ) : null}
          <Button size="icon-sm" variant="ghost" title="Hide the sidebar (⌘B)" onClick={onCollapse}>
            <PanelLeftCloseIcon />
          </Button>
        </div>
      </div>

      <div className="px-2 py-2">
        <SidebarActions onJoin={onJoinLink} mission={mission} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {error !== null ? (
          <p role="alert" className="mx-1 mb-2 rounded-lg bg-error-surface px-2 py-1.5 text-2xs text-destructive-foreground">
            {reason(error)}
          </p>
        ) : null}
        <div className="flex items-center border-t border-sidebar-border px-2.5 pt-3 pb-1">
          <p className="flex-1 text-xs font-medium text-sidebar-muted-foreground">{t("Channels")}</p>
          {manages ? (
            <Button size="icon-xs" variant="ghost" title={t("New channel")} aria-label={t("New channel")} onClick={onNewChannel}>
              <PlusIcon />
            </Button>
          ) : null}
        </div>
        {data === null && error === null ? (
          <div aria-busy="true" className="flex flex-col gap-1.5 px-3 py-1.5">
            <Skeleton className="h-3.5 w-[70%] rounded-full" />
            <Skeleton className="h-3.5 w-[55%] rounded-full" />
          </div>
        ) : null}
        {data?.channels.length === 0 ? <p className="px-3 py-1 text-xs text-sidebar-muted-foreground">{t("No channels yet")}</p> : null}
        {data?.channels.map((channel) => (
          <div key={channel.id} className="mb-1">
            <div id={`channel-${channel.id}`} tabIndex={-1} className="group/channel flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm text-sidebar-muted-foreground outline-none hover:bg-foreground/5 hover:text-sidebar-foreground focus:bg-foreground/10 focus:text-sidebar-foreground">
              <HashIcon className="size-5 shrink-0" />
              <span className="min-w-0 flex-1 truncate font-semibold" title={channel.description ?? channel.name}>{channel.name}</span>
              {manages ? (
                <Menu>
                  <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="opacity-0 group-hover/channel:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100" />} aria-label={t("Channel actions")}>
                    <EllipsisIcon />
                  </MenuTrigger>
                  <MenuPopup align="end" className="min-w-48">
                    <MenuItem onClick={() => onAsk({ kind: "rename-channel", channel: channel.id, name: channel.name })}>
                      <PencilIcon /> {t("Rename channel")}
                    </MenuItem>
                    <MenuItem variant="destructive" onClick={() => onAsk({ kind: "archive-channel", channel: channel.id, name: channel.name })}>
                      <ArchiveIcon /> {t("Archive channel")}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
              <Button size="icon-xs" variant="ghost" className="opacity-0 group-hover/channel:opacity-100 focus-visible:opacity-100" title={t("Share a new room here")} aria-label={t("Share a new room here")} onClick={() => onShare(channel.id)}>
                <PlusIcon />
              </Button>
            </div>
            <div className="flex flex-col gap-px">
              {data.rooms[channel.id]?.map((room) => {
                const way = wayIn(room);
                return (
                  <div key={room.id} className="group/row relative">
                    <button
                      type="button"
                      data-active={active === room.id || undefined}
                      disabled={way.kind === "away"}
                      title={way.kind === "away" ? t("The host is offline") : (room.repo ?? undefined)}
                      onClick={() => onOpen(channel.id, room)}
                      className="flex w-full min-w-0 items-center gap-2.5 rounded-lg py-1.5 ps-4 pe-2 text-left text-sm text-sidebar-muted-foreground hover:bg-foreground/5 hover:text-sidebar-foreground disabled:opacity-55 disabled:hover:bg-transparent data-active:bg-foreground/10 data-active:text-sidebar-foreground"
                    >
                      <span className="relative shrink-0">
                        <Avatar name={owner(room.owner_account_id) || room.owner_account_id} className="block size-8" />
                        <span className={cn("absolute -end-0.5 -bottom-0.5 size-3 rounded-full border-2 border-sidebar", DOT[room.status])} title={t(room.status)} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{room.title ?? t("New session")}</span>
                        <span className="block truncate text-2xs text-sidebar-muted-foreground">
                          {[room.owner_account_id === view.me.account_id ? t("You") : owner(room.owner_account_id), room.repo].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </button>
                    {joined.has(room.id) ? (
                      <Menu>
                        <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="absolute end-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 data-popup-open:opacity-100" />} aria-label="Joined session actions">
                          <EllipsisIcon />
                        </MenuTrigger>
                        <MenuPopup align="end" className="min-w-48">
                          <MenuItem variant="destructive" onClick={() => onLeave(room.id)}>
                            <DoorOpenIcon /> {t("Leave and forget")}
                          </MenuItem>
                        </MenuPopup>
                      </Menu>
                    ) : null}
                  </div>
                );
              })}
              {data.rooms[channel.id]?.length === 0 ? <p className="h-6 ps-4 text-xs leading-6 text-sidebar-muted-foreground">{t("No shared rooms")}</p> : null}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}
