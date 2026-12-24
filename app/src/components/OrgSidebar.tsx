// One organization: its channels, and under each the rooms shared there (ADR 0021, 0025).
import { BookOpenIcon, CheckIcon, ChevronDownIcon, PencilIcon, PlusIcon, Settings2Icon, UserPlusIcon, XIcon } from "lucide-react";
import type { ChosenPresence, Conversation, OrganizationView, Profile, SharedRoom } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { Organized, Polled, WayIn } from "~/state/hub";
import type { HubAsk } from "./HubDialogs";
import type { Thread } from "./AppSidebar";
import { ResizeHandle } from "./ResizeHandle";
import { SettingsButton } from "./SettingsButton";
import { SidebarActions, type InboxEntry, type Mission } from "./SidebarActions";
import { Button } from "./ui/button";
import { PersonAvatar, PRESENCE_DOT, PRESENCE_LABEL } from "./hub/people";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { Skeleton } from "./ui/skeleton";
import { ChannelBlock, OwnerItems, useFolded } from "./hub/ChannelBlock";
import { useRoomDoor } from "./hub/RoomEntry";
import { DirectList, NewMessage } from "./hub/DirectMessages";
import { ConsentAsk } from "./hub/HubConnectors";
import { OrgBanner } from "./hub/OrgBanner";
import { useChat, type OrgChat } from "~/state/chat";
import { useEffect, useState } from "react";
import { roomState, waitsForMe, type RoomState } from "~/lib/roomState";
import { useMission, type Card } from "~/state/mission";
import { useHomes } from "~/state/roomHomes";
import { firstSight, useVisits } from "~/state/roomVisits";
import { SidebarRooms, type SidebarRoom } from "./hub/SidebarRooms";
import { roomActivity } from "./chat/work";
import { shell } from "~/platform";

/** Who this person is here, how they show, and the way to their profile and the settings. */
/** You in the organization: your status and the way to your profile and the settings, at the foot of the left column. */
export function UserPanel({ me, nickname, onPresence, onEditProfile, onSettings }: { me: Profile | null; nickname: string; onPresence: (presence: ChosenPresence) => void; onEditProfile: () => void; onSettings?: (section?: "about") => void }) {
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
        <SettingsButton onOpen={(section) => onSettings(section === "about" ? "about" : undefined)} />
      ) : null}
    </div>
  );
}

/** A session this computer keeps: whether this app runs it now and can stop it, and what its hover tells. */
export interface HereSession {
  stoppable: boolean;
  asked?: string | undefined;
  folder: string | null;
}

export function OrgSidebar({
  view,
  organization,
  active,
  joined,
  width,
  onWidth,
  onOpen,
  onOpenCard,
  onLeave,
  onRemoveRoom,
  wayIn,
  onNewChannel,
  onInvite,
  own,
  here,
  onNewSession,
  onOpenOwn,
  onStop,
  onDelete,
  onShare,
  onAsk,
  onJoinLink,
  mission,
  inbox,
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
  onOpen: (channel: string, room: SharedRoom) => void;
  /** Opens a session this computer hosts or joined, as mission control does. */
  onOpenCard: (card: Card) => void;
  onLeave: (room: string) => void;
  /** Takes a room off its channel, for its owner or a manager. */
  onRemoveRoom: (channel: string, room: string) => void;
  /** How this computer would reach a shared room. */
  wayIn: (room: SharedRoom) => WayIn;
  onNewChannel: () => void;
  onInvite: () => void;
  /** This person's private sessions of this organization, which only this computer knows. */
  own: (Thread & { folder: string })[];
  /** Every session this computer keeps, shared ones too, and whether this app runs it now and can stop it. */
  here: ReadonlyMap<string, HereSession>;
  /** A new session, in `channel` when asked from one. */
  onNewSession: (channel: string | null) => void;
  onOpenOwn: (folder: string, room: string) => void;
  onStop: (room: string) => void;
  onDelete: (room: string) => void;
  onShare: (channel: string) => void;
  onAsk: (ask: HubAsk) => void;
  onJoinLink: () => void;
  mission: Mission;
  inbox?: InboxEntry;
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
  const cards = useMission();
  const visits = useVisits();
  const me = view.me.account_id;
  // Who may join one's own rooms, and who sees them, from their rows under "My sessions".
  const door = useRoomDoor({ members: data?.members ?? [], entries, me, nameOf: owner, refresh: organization.refresh });
  const cardOf = new Map(cards.map((card) => [card.room, card]));
  const listed = (data?.channels ?? []).flatMap((channel) => (data?.rooms[channel.id] ?? []).map((room) => ({ channel, room })));
  const hubRoom = new Map(listed.map((item) => [item.room.id, item]));
  const stateOf = (room: SharedRoom): RoomState => roomState(room, cardOf.get(room.id), active === room.id ? Date.now() : visits.seen[room.id], visits.finished[room.id]);
  const noteOf = (state: RoomState, card: Card | undefined, room: SharedRoom | undefined): string | null => {
    if (state === "waiting" && card) return card.approvals.length > 0 ? t("Needs your approval") : card.questions.length > 0 ? t("Has a question") : t("Someone wants to join");
    if (state === "running") return card?.doing ? t(card.doing.text, { thing: card.doing.thing }) : roomActivity(room?.activity ?? null);
    if (state === "offline") return t("The host is offline");
    return null;
  };
  const ownerOf = (room: SharedRoom | undefined) => (room === undefined || room.owner_account_id === me ? null : { account: room.owner_account_id, name: owner(room.owner_account_id) });
  const homes = useHomes();
  // What waits for this person here, from the sessions this computer is in: the hub cannot say whom a room waits for.
  // Another organization's waits are on its tile in the rail and in mission control; a room never listed anywhere stays.
  const waiting: SidebarRoom[] = cards
    .filter((card) => waitsForMe(card) && (homes[card.room] ?? view.organization.id) === view.organization.id)
    .sort((a, b) => a.lastActivity - b.lastActivity)
    .map((card) => {
      const found = hubRoom.get(card.room);
      return { id: card.room, title: found?.room.title ?? card.title, asked: here.get(card.room)?.asked, folder: here.get(card.room)?.folder, state: "waiting", note: noteOf("waiting", card, found?.room), owner: ownerOf(found?.room), channel: found?.channel.name ?? null, open: () => (found ? onOpen(found.channel.id, found.room) : onOpenCard(card)) };
    });
  // A room that waits is listed once, under "Waiting for you"; it goes back to its place in "In progress" when answered.
  const waitingIds = new Set(waiting.map((room) => room.id));
  const since = (room: string) => visits.since[room] ?? Number.MAX_SAFE_INTEGER;
  const shared = (item: { channel: { id: string; name: string }; room: SharedRoom }): SidebarRoom => {
    const state = stateOf(item.room);
    const asking = item.room.entry === "owner" ? entries.filter((entry) => entry.room_id === item.room.id && entry.account_id !== me).length : 0;
    const manage = item.room.entry === "owner" ? (
      <>
        <OwnerItems room={item.room} waiting={asking} onAsk={onAsk} onPeople={door.people} onVisibility={door.setVisibility} />
        <MenuSeparator />
        <MenuItem variant="destructive" onClick={() => onRemoveRoom(item.channel.id, item.room.id)}>
          <XIcon /> {t("Remove from channel")}
        </MenuItem>
      </>
    ) : undefined;
    const note = noteOf(state, cardOf.get(item.room.id), item.room) ?? (asking > 0 ? t("Someone wants to join") : null);
    return { id: item.room.id, title: item.room.title ?? t("New session"), state, note, owner: ownerOf(item.room), channel: item.channel.name, open: () => onOpen(item.channel.id, item.room), people: item.room.people, manage };
  };
  // A shared room of one's own is stopped and deleted where its session is kept: from another computer
  // a delete would reach nothing, and the row would stay.
  const kept = (room: string): Pick<SidebarRoom, "stop" | "remove" | "asked" | "folder"> => {
    const found = here.get(room);
    if (found === undefined) return {};
    const { stoppable, asked, folder } = found;
    return { asked, folder, stop: stoppable ? () => onStop(room) : undefined, remove: shell().kind === "desktop" ? () => onDelete(room) : undefined };
  };
  const mine: SidebarRoom[] = [
    ...listed.filter((item) => item.room.owner_account_id === me).map((item) => ({ at: since(item.room.id), made: item.room.created_at, row: { ...shared(item), ...kept(item.room.id) } })),
    ...own.map((thread) => {
      const card = cardOf.get(thread.room);
      const state: RoomState = card ? roomState(undefined, card, active === thread.room ? Date.now() : visits.seen[thread.room], visits.finished[thread.room]) : thread.running ? "running" : "idle";
      return {
        at: since(thread.room),
        made: thread.updatedAt,
        row: {
          id: thread.room, title: thread.title, asked: thread.asked, folder: thread.folder, state, note: noteOf(state, card, undefined), owner: null, channel: null, open: () => onOpenOwn(thread.folder, thread.room), local: true,
          stop: here.get(thread.room)?.stoppable ? () => onStop(thread.room) : undefined,
          // The engine deletes a session only for the app on its computer: a page is always refused.
          remove: shell().kind === "desktop" ? () => onDelete(thread.room) : undefined,
        } satisfies SidebarRoom,
      };
    }),
  ]
    .sort((a, b) => a.at - b.at || a.made.localeCompare(b.made))
    .map((item) => item.row)
    .filter((row) => !waitingIds.has(row.id));
  // Others' rooms, the ones this person is in among them, are under their channels (ChannelBlock).
  const shown = [...waiting, ...mine].map((room) => room.id).join(" ");
  useEffect(() => firstSight(shown === "" ? [] : shown.split(" ")), [shown]);
  const [writing, setWriting] = useState(false);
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
              <MenuItem onClick={() => onContext(null)}>
                <BookOpenIcon /> {t("Organization pages")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => onAsk({ kind: "settings", section: "people" })}>
                <Settings2Icon /> {t("Organization settings")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
        <div className="no-drag relative flex items-center">
          {manages ? (
            <Button size="icon-sm" variant="ghost" data-tour="invite" title={t("Invite people")} aria-label={t("Invite people")} onClick={onInvite}>
              <UserPlusIcon />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="px-2 py-2">
        <SidebarActions onNew={shell().can.host ? () => onNewSession(null) : undefined} onJoin={onJoinLink} mission={mission} inbox={inbox} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <div data-tour="sidebar">
        {consents.map((consent) => (
          <ConsentAsk key={consent.id} consent={consent} onDone={() => undefined} />
        ))}
        <SidebarRooms waiting={waiting} mine={mine} active={active} onMore={mission.onToggle} onNew={shell().can.host ? () => onNewSession(null) : undefined} />
        {door.view}
        <div data-tour="channels">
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
            me={me}
            manages={manages}
            chatAt={chatAt}
            unread={unread}
            folded={fold.folded}
            onFold={fold.toggle}
            stateOf={stateOf}
            onChannel={onChannel}
            onTopic={onTopic}
            onNew={onNewSession}
            onShare={onShare}
            onAsk={onAsk}
            onContext={onContext}
            entries={entries}
            tree={{ members: data.members, joined, active, nameOf: owner, wayIn, onOpen: (room) => onOpen(channel.id, room), onLeave, onRemoveRoom, refresh: organization.refresh }}
          />
        ))}
        </div>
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
        </div>
      </div>
    </aside>
  );
}
