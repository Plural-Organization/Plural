import { Button, Description, Header, Label, ListBox, Separator, type Selection } from "@heroui/react";
import { Desktop, Eye, GearSix, Plus, Warning, SidebarSimple } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { reachable, type SessionCard } from "@plural/client";
import type { Space } from "../App";
import type { AccountState } from "../hooks/useAccount";
import type { TeamState } from "../hooks/useTeam";
import { AccountModal } from "./AccountModal";
import { ComputerStatus } from "./ComputerStatus";
import type { DaemonPhase } from "../hooks/useDaemon";
import { hostOf } from "../lib/links";
import { savedRooms, type SavedRoom } from "../lib/saved";
import { TeamSwitcher } from "./TeamSwitcher";
import { TeamWindow } from "./TeamWindow";
import { LogoMark } from "./LogoMark";
import { PersonAvatar } from "./PersonAvatar";
import { AgentLogo } from "./AgentLogo";
import { agentMark } from "../lib/agents";

const STATUS = { running: "Working", waiting: "Waiting for its host", idle: "Idle" } as const;

interface RailProps {
  team: TeamState;
  account: AccountState;
  spaces: Space[];
  active: string | null;
  /** The computer's Plural program, as the page last found it. */
  daemon: { phase: DaemonPhase; stuck: boolean };
  /** This computer's projects and their sessions, on top of the list. */
  projects?: ReactNode;
  /** Rooms the projects already list, so they are not listed twice. */
  inProjects?: ReadonlySet<string>;
  /** A new session in the most recent project, or in a folder to choose. */
  onNewSession: () => void;
  onSwitch: (room: string) => void;
  /** Opens a room this browser was in and that is not open now. */
  onReopen: (room: SavedRoom) => void;
  onWatch: (card: SessionCard, url: string) => void;
  onAdd: () => void;
  onStart: () => void;
  onCreateTeam: () => void;
  onHide: () => void;
  /** Opens the person's computers; left out where remote control is off. */
  onComputers?: () => void;
}

// The left column: the team's live sessions and the rooms joined by link. Picking one opens it on the right, and
// a room stays connected once opened, so moving back is instant.
export function Rail({ team, account, spaces, active, daemon, projects, inProjects = new Set(), onNewSession, onSwitch, onReopen, onWatch, onAdd, onStart, onCreateTeam, onHide, onComputers }: RailProps) {
  const [note, setNote] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const signedIn = account.status === "in" && account.account !== null;
  const profile = team.team?.profile ?? null;
  const open = new Set(spaces.map((space) => space.link.room));
  const teamRooms = new Set(team.sessions.map((card) => card.room));
  const byLink = spaces.filter((space) => !teamRooms.has(space.link.room) && !inProjects.has(space.link.room));
  // Open rooms live only as long as the page; these bring one back after a reload or after leaving it.
  const earlier = savedRooms().filter((saved) => !open.has(saved.room) && !teamRooms.has(saved.room) && !inProjects.has(saved.room));
  const selected = new Set(active === null ? [] : [active]);

  const pick = (keys: Selection) => {
    if (keys === "all") {
      return;
    }
    const room = String([...keys][0] ?? "");
    if (room === "" || room === active) {
      return;
    }
    if (open.has(room)) {
      onSwitch(room);
      return;
    }
    const saved = earlier.find((item) => item.room === room);
    if (saved !== undefined) {
      onReopen(saved);
      return;
    }
    const card = team.sessions.find((item) => item.room === room);
    if (card === undefined) {
      return;
    }
    const url = reachable(card, window.location.protocol);
    if (url === null) {
      setNote(`${card.owner}'s session is reached only over plain ws://, which an https page cannot open.`);
      return;
    }
    setNote(null);
    onWatch(card, url);
  };

  return (
    <aside className="rail frame flex h-full min-h-0 flex-col" aria-label="Sessions">
      <div className="flex h-14 flex-none items-center gap-2.5 px-4">
        <LogoMark size={26} className="text-foreground" />
        <span className="font-display text-lg font-semibold tracking-[-0.03em]">plural</span>
        <Button isIconOnly variant="ghost" size="sm" className="ml-auto" aria-label="Hide the sessions" onPress={onHide}>
          <SidebarSimple size={18} />
        </Button>
      </div>
      <div className="flex flex-none items-center gap-1 px-2 pb-2">
        <div className="min-w-0 flex-1">
          <TeamSwitcher team={team} onCreate={onCreateTeam} onJoin={onAdd} />
        </div>
        {profile !== null ? (
          <Button isIconOnly variant="ghost" size="sm" aria-label={`Manage ${profile.team_name}`} onPress={() => setManaging(true)}>
            <GearSix size={17} />
          </Button>
        ) : null}
      </div>
      <Separator />
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {projects}
        {profile !== null ? (
          <section aria-label={profile.team_name} className={projects ? "mt-3" : undefined}>
            {team.sessions.length === 0 ? (
              <div className="flex flex-col items-start gap-3 px-2.5 py-2">
                <p className="text-sm leading-relaxed text-muted">Nobody shares a session in {profile.team_name} right now. Start one, or wait: sessions show up here the moment someone does.</p>
                {account.status === "in" && account.account !== null ? (
                  <Button size="sm" onPress={onStart}>
                    <Plus size={15} />
                    Start a room in {profile.team_name}
                  </Button>
                ) : (
                  <p className="text-sm leading-relaxed text-muted">Sign in to start a room from here.</p>
                )}
              </div>
            ) : (
              <ListBox aria-label={`${profile.team_name} sessions`} selectionMode="single" selectedKeys={selected} onSelectionChange={pick}>
                {team.sessions.map((card) => (
                  <ListBox.Item key={card.room} id={card.room} textValue={card.owner}>
                    <span className="relative flex-none">
                      <PersonAvatar seed={card.owner} />
                      {agentMark(card.agent) ? (
                        <span className="absolute -right-1 -bottom-1 grid size-[18px] place-items-center rounded-full border-2 border-surface bg-surface-secondary">
                          <AgentLogo label={card.agent} size={10} />
                        </span>
                      ) : null}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <Label className="truncate">{card.owner}</Label>
                      <Description className="truncate">{card.title ?? `${card.repo}${card.branch ? ` on ${card.branch}` : ""}`}</Description>
                    </div>
                    <span className="flex flex-none items-center gap-2">
                      {(card.conflicts?.length ?? 0) > 0 ? <Warning size={14} weight="fill" className="text-warning" aria-label="Same files changed elsewhere" /> : null}
                      {card.viewers > 0 ? <span className="flex items-center gap-1 text-xs text-muted"><Eye size={13} />{card.viewers}</span> : null}
                      <i className="status-dot" data-status={card.status} title={STATUS[card.status] ?? STATUS.idle} />
                    </span>
                  </ListBox.Item>
                ))}
              </ListBox>
            )}
          </section>
        ) : null}

        {byLink.length > 0 ? (
          <ListBox aria-label="Rooms joined by link" selectionMode="single" selectedKeys={selected} onSelectionChange={pick} className={profile !== null ? "mt-3" : ""}>
            <ListBox.Section>
              <Header>Joined by link</Header>
              {byLink.map((space) => (
                <ListBox.Item key={space.link.room} id={space.link.room} textValue={space.owner ?? space.link.room}>
                  <PersonAvatar seed={space.link.room} />
                  <div className="flex min-w-0 flex-col">
                    <Label className="truncate">{space.owner ?? "Room"}</Label>
                    <Description className="truncate" title={space.link.room}>{space.owner !== null && space.owner === space.name ? "Your room" : "Room link"}</Description>
                  </div>
                </ListBox.Item>
              ))}
            </ListBox.Section>
          </ListBox>
        ) : null}

        {earlier.length > 0 ? (
          <ListBox aria-label="Rooms you were in" selectionMode="single" selectedKeys={selected} onSelectionChange={pick} className={profile !== null || byLink.length > 0 ? "mt-3" : ""}>
            <ListBox.Section>
              <Header>Rooms you were in</Header>
              {earlier.map((saved) => (
                <ListBox.Item key={saved.room} id={saved.room} textValue={saved.room}>
                  <PersonAvatar seed={saved.room} />
                  <div className="flex min-w-0 flex-col">
                    <Label className="truncate font-mono text-[13px]">{saved.room}</Label>
                    <Description className="truncate">as {saved.name} on {hostOf(saved.url)}</Description>
                  </div>
                </ListBox.Item>
              ))}
            </ListBox.Section>
          </ListBox>
        ) : null}
      </div>

      {note !== null ? <p className="px-4 pb-2 text-[13px] leading-snug text-muted">{note}</p> : null}
      {team.error !== null ? <p className="px-4 pb-2 text-[13px] leading-snug text-warning">{team.error}</p> : null}
      <Separator />
      <div className="flex flex-none flex-col gap-2 p-3">
        {signedIn ? <ComputerStatus phase={daemon.phase} stuck={daemon.stuck} onFix={onStart} /> : null}
        {account.status === "in" && account.account !== null ? (
          <>
            <Button size="sm" fullWidth onPress={onNewSession}>
              <Plus size={15} />
              New session
            </Button>
            {profile !== null ? (
              <Button variant="tertiary" size="sm" fullWidth onPress={onStart}>
                <Plus size={15} />
                Start a room in {profile.team_name}
              </Button>
            ) : null}
          </>
        ) : null}
        {onComputers === undefined ? null : (
          <Button variant="tertiary" size="sm" fullWidth onPress={onComputers}>
            <Desktop size={15} />
            My computers
          </Button>
        )}
        <Button variant="tertiary" size="sm" fullWidth onPress={onAdd}>
          <Plus size={15} />
          Join a room
        </Button>
        {account.status === "in" && account.account !== null ? (
          <Button variant="ghost" size="sm" fullWidth className="justify-start gap-2.5" onPress={() => setAccountOpen(true)}>
            <PersonAvatar seed={account.account.email} />
            <span className="min-w-0 flex-1 truncate text-left text-sm">{account.account.email}</span>
          </Button>
        ) : null}
      </div>
      {accountOpen ? <AccountModal state={account} onClose={() => setAccountOpen(false)} /> : null}
      {managing && profile !== null ? <TeamWindow team={team} onClose={() => setManaging(false)} /> : null}
    </aside>
  );
}
