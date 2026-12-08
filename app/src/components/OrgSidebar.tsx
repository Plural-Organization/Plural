// One organization: its channels, and under each the rooms shared there (ADR 0021, 0025).
import { BookMarkedIcon, BookOpenIcon, CheckIcon, ChevronDownIcon, LockIcon, PencilIcon, PlugIcon, PlusIcon, Settings2Icon, UserPlusIcon, UsersIcon } from "lucide-react";
import type { ChosenPresence, Conversation, OrganizationView, Profile, RoomVisibility, SharedRoom } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import type { Organized, Polled, WayIn } from "~/state/hub";
import type { HubAsk } from "./HubDialogs";
import { ThreadRow, type Thread } from "./AppSidebar";
import { ResizeHandle } from "./ResizeHandle";
import { SidebarActions, type Mission } from "./SidebarActions";
import { Button } from "./ui/button";
import { PersonAvatar, PRESENCE_DOT, PRESENCE_LABEL } from "./hub/people";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { Skeleton } from "./ui/skeleton";
import { ChannelBlock, useFolded } from "./hub/ChannelBlock";
import { AskIn, RoomPeople } from "./hub/RoomEntry";
import { DirectList, NewMessage } from "./hub/DirectMessages";
import { ConsentAsk } from "./hub/HubConnectors";
import { OrgBanner } from "./hub/OrgBanner";
import { hub } from "~/state/hub";
import { useChat, type OrgChat } from "~/state/chat";
import { useState } from "react";
import { shell } from "~/platform";

/** Who this person is here, how they show, and the way to their profile and the settings. */
/** You in the organization: your status and the way to your profile and the settings, at the foot of the left column. */
export function UserPanel({ me, nickname, onPresence, onEditProfile, onSettings }: { me: Profile | null; nickname: string; onPresence: (presence: ChosenPresence) => void; onEditProfile: () => void; onSettings?: () => void }) {
  const presence = me?.presence ?? "offline";
  const status = me?.custom_status;
  return (
    <div className="flex items-center gap-1 rounded-xl border border-sidebar-border bg-[color-mix(in_oklab,var(--sidebar-foreground)_5%,var(--sidebar))] p-1.5">
      <Menu>
        <MenuTrigger render={<button type="button" className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[var(--control-radius)] px-1.5 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring" />} aria-label={t("Set your status")}>
          <PersonAvatar profile={me ?? undefined} account={me?.account_id ?? nickname} name={nickname} size={32} presence={presence} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm leading-tight font-semibold">{nickname || me?.display_name}</span>
            <span className="block truncate text-2xs leading-tight text-sidebar-muted-foreground">{status?.text || status?.emoji ? `${status.emoji ?? ""} ${status.text ?? ""}`.trim() : t(PRESENCE_LABEL[presence])}</span>
          </span>
        </MenuTrigger>
        <MenuPopup side="top" align="start" className="min-w-56">
          {(["online", "idle", "dnd", "invisible"] as const).map((choice) => (
            <MenuItem key={choice} onClick={() => onPresence(choice)}>
              <span className={cn("size-2.5 rounded-full", choice === "invisible" ? "shadow-[inset_0_0_0_2px_var(--color-muted-foreground)]" : PRESENCE_DOT[choice])} />
              <span className="flex-1">{t(PRESENCE_LABEL[choice])}</span>
              {presence === choice ? <CheckIcon className="size-3.5" /> : null}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={onEditProfile}>
            <PencilIcon /> {t("Edit profile")}
          </MenuItem>
        </MenuPopup>
      </Menu>
      {onSettings ? (
        <Button size="icon-sm" variant="ghost" title={t("Settings")} aria-label={t("Settings")} onClick={onSettings}>
          <Settings2Icon />
        </Button>
      ) : null}
    </div>
  );
}

export function OrgSidebar({
  view,
  organization,
  active,
  joined,
  width,
  onWidth,
  wayIn,
  onOpen,
  onLeave,
  onRemoveRoom,
  onNewChannel,
  onInvite,
  own,
  onNewSession,
  onOpenOwn,
  onStop,
  onDelete,
  onShare,
  onAsk,
  onJoinLink,
  mission,
  chatAt,
  chat,
  conversations,
  onDirect,
  onStarted,
  onChannel,
  onTopic,
  onContext,
}: {
  view: OrganizationView;
  organization: Polled<Organized>;
  active: string | null;
  /** The rooms this person is in as a visitor, which they may leave. */
  joined: ReadonlySet<string>;
  width: number;
  onWidth: (width: number) => void;
  wayIn: (room: SharedRoom) => WayIn;
  onOpen: (channel: string, room: SharedRoom) => void;
  onLeave: (room: string) => void;
  /** Stops showing a room in its channel: its owner's, or anyone's for an admin. */
  onRemoveRoom: (channel: string, room: string) => void;
  onNewChannel: () => void;
  onInvite: () => void;
  /** This person's private sessions of this organization, which only this computer knows. */
  own: (Thread & { folder: string })[];
  /** A new session, in `channel` when asked from one. */
  onNewSession: (channel: string | null) => void;
  onOpenOwn: (folder: string, room: string) => void;
  onStop: (room: string) => void;
  onDelete: (room: string) => void;
  onShare: (channel: string) => void;
  onAsk: (ask: HubAsk) => void;
  onJoinLink: () => void;
  mission: Mission;
  /** The chat on screen, if any. */
  chatAt: { channel: string; topic: string | null } | null;
  /** The organization's chat: its topics, what is unread, the asks and consents waiting. */
  chat: OrgChat | null;
  /** This person's direct messages (plan stage 2). */
  conversations: Conversation[];
  onDirect: (conversation: string) => void;
  onStarted: (conversation: Conversation) => void;
  onChannel: (channel: string) => void;
  onTopic: (channel: string, topic: string) => void;
  /** Opens the context: the organization's, or a channel's. */
  onContext: (channel: string | null) => void;
}) {
  const manages = view.me.role === "owner" || view.me.role === "admin";
  const topics = useChat(chat, (state) => state.topics);
  const unread = useChat(chat, (state) => state.unread);
  // Asks into private rooms not answered yet (plan stage 2).
  const entries = useChat(chat, (state) => state.entries);
  // Rooms asking to use this person's own connectors (ADR 0030).
  const consents = useChat(chat, (state) => state.consents);
  const { data, error } = organization;
  const owner = (account: string) => data?.members.find((member) => member.account_id === account)?.name ?? "";
  const fold = useFolded();
  const [door, setDoor] = useState<{ kind: "ask" | "people"; room: SharedRoom } | null>(null);
  const [doorProblem, setDoorProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const setVisibility = (room: SharedRoom, visibility: RoomVisibility) => {
    setDoorProblem(null);
    hub()
      .updateRoom(room.channel_id, room.id, { visibility })
      .then(() => {
        organization.refresh();
        if (visibility !== "open" && room.visibility === "open") setDoor({ kind: "people", room: { ...room, visibility } });
      }, (error: unknown) => setDoorProblem(reason(error)));
  };
  return (
    <aside data-app-sidebar className="relative flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground phone:w-full!" style={{ width }}>
      <ResizeHandle side="left" width={width} onWidth={onWidth} />
      <div className="drag-region relative flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 overflow-hidden rounded-tl-[inherit] border-b border-sidebar-border px-3">
        {/* The organization's banner, faint behind its name, so each one reads as its own place. Rounded
            like the panel's corner, or its square corner shows past it. */}
        <OrgBanner look={view.organization} className="pointer-events-none absolute inset-0 opacity-35" />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-r from-sidebar/30 via-sidebar/60 to-sidebar" />
        <div className="relative min-w-0 flex-1">
          <Menu>
            <MenuTrigger className="no-drag flex max-w-full items-center gap-1 rounded-md text-sm phone:min-h-11 phone:text-base font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="truncate">{view.organization.name}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="start" className="min-w-48">
              <MenuItem onClick={() => onAsk({ kind: "members" })}>
                <UsersIcon /> {t("Members")}
              </MenuItem>
              <MenuItem onClick={() => onContext(null)}>
                <BookOpenIcon /> {t("Organization context")}
              </MenuItem>
              <MenuItem onClick={() => onAsk({ kind: "connectors" })}>
                <PlugIcon /> {t("Connectors")}
              </MenuItem>
              <MenuItem onClick={() => onAsk({ kind: "skills", at: { level: "organization", organization: view.organization.id, may: manages } })}>
                <BookMarkedIcon /> {t("Skills")}
              </MenuItem>
              {view.me.role === "owner" ? (
                <MenuItem onClick={() => onAsk({ kind: "edit-organization" })}>
                  <PencilIcon /> {t("Organization settings")}
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
        <div className="no-drag relative flex items-center">
          {manages ? (
            <Button size="icon-sm" variant="ghost" title={t("Invite people")} aria-label={t("Invite people")} onClick={onInvite}>
              <UserPlusIcon />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="px-2 py-2">
        <SidebarActions onNew={shell().can.host ? () => onNewSession(null) : undefined} onJoin={onJoinLink} mission={mission} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {error !== null ? (
          <p role="alert" className="mx-1 mb-2 rounded-lg bg-error-surface px-2 py-1.5 text-2xs text-destructive-foreground">
            {reason(error)}
          </p>
        ) : null}
        {consents.map((consent) => (
          <ConsentAsk key={consent.id} consent={consent} onDone={() => undefined} />
        ))}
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
          <ChannelBlock
            key={channel.id}
            channel={channel}
            topics={topics[channel.id] ?? []}
            rooms={data.rooms[channel.id]}
            me={view.me.account_id}
            manages={manages}
            active={active}
            chatAt={chatAt}
            unread={unread}
            joined={joined}
            folded={fold.folded}
            onFold={fold.toggle}
            ownerName={owner}
            wayIn={wayIn}
            onChannel={onChannel}
            onTopic={onTopic}
            onOpen={onOpen}
            onLeave={onLeave}
            onRemoveRoom={onRemoveRoom}
            onNew={onNewSession}
            onShare={onShare}
            onAsk={onAsk}
            onContext={onContext}
            entries={entries}
            onAskIn={(room) => setDoor({ kind: "ask", room })}
            onPeople={(room) => setDoor({ kind: "people", room })}
            onVisibility={setVisibility}
          />
        ))}
        {own.length > 0 ? (
          <section aria-labelledby="own-sessions" className="mb-1.5 border-t border-sidebar-border pt-3">
            <p id="own-sessions" className="flex items-center gap-1.5 px-2.5 pb-1 text-xs font-medium text-sidebar-muted-foreground" title={t("Stays on this computer; the organization never sees it")}>
              <LockIcon className="size-3" /> {t("Only me")}
            </p>
            <div className="flex flex-col gap-px">
              {own.map((thread) => (
                <ThreadRow key={thread.room} thread={thread} depth={0} active={active === thread.room} branches={0} open={false} onToggle={() => undefined} onOpen={() => onOpenOwn(thread.folder, thread.room)} onStop={() => onStop(thread.room)} onDelete={() => onDelete(thread.room)} />
              ))}
            </div>
          </section>
        ) : null}
        <DirectList
          conversations={conversations}
          me={view.me.account_id}
          nameOf={(account) => owner(account) || account}
          active={chatAt?.channel ?? null}
          unread={unread}
          folded={fold.folded("dms")}
          onFold={() => fold.toggle("dms")}
          onOpen={onDirect}
          onNew={() => setWriting(true)}
        />
        {writing ? <NewMessage organization={view.organization.id} members={data?.members ?? []} me={view.me.account_id} onStarted={onStarted} onClose={() => setWriting(false)} /> : null}
        {doorProblem !== null ? <p role="alert" className="mx-1 mt-2 rounded-lg bg-error-surface px-2 py-1.5 text-2xs text-destructive-foreground">{doorProblem}</p> : null}
        {door?.kind === "ask" ? <AskIn room={door.room} ownerName={owner(door.room.owner_account_id)} onClose={() => { setDoor(null); organization.refresh(); }} /> : null}
        {door?.kind === "people" ? <RoomPeople room={door.room} members={data?.members ?? []} entries={entries} me={view.me.account_id} onChanged={organization.refresh} onClose={() => setDoor(null)} /> : null}
      </div>
    </aside>
  );
}
