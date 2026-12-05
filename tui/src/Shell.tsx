import { useRenderer } from "@opentui/react";
import { askTeammate, pickTeamSession, teamJoinCommand, type Session, type SessionCard, type TeamView, type TeamWatcher } from "@plural/client";
import { useEffect, useMemo, useState } from "react";
import { App, type AppProps } from "./App";
import type { AskTarget } from "./commands";
import { buildSpaces, OWN, ownConflicts, type Phase, type Summary, type Visit } from "./spaces";
import { DEFAULT_SETTINGS, type Settings } from "@plural/engine/settings";
import { createTeamInvite, type Team } from "./team";

export interface ShellProps {
  app: AppProps;
  team: Team | null;
  watcher?: TeamWatcher;
  home: string;
  shareHost?: (folder: string) => Promise<void>;
  // Leaves the team on the relay and forgets it here; without it the panel has no leave button.
  leave?: (team: Team) => Promise<void>;
  connect: (card: SessionCard, team: Team) => Session;
}

interface Open extends Visit {
  client: Session;
}

const TITLES: Record<Phase, string> = {
  waiting: "plural · ⚠ waiting for you",
  running: "plural · ● working",
  done: "plural · ✓ done",
  idle: "plural",
};

export function Shell({ app, team: joined, watcher, home, shareHost, leave: leaveOnRelay, connect }: ShellProps) {
  const renderer = useRenderer();
  const [settings, setSettings] = useState<Settings>(app.settings ?? DEFAULT_SETTINGS);
  // Leaving takes effect at once: the panel, the visits and the host's share go, whatever the relay is doing.
  const [left, setLeft] = useState(false);
  const team = left ? null : joined;
  const [view, setView] = useState<TeamView | null>(watcher?.view ?? null);
  const [visits, setVisits] = useState<Open[]>([]);
  const [active, setActive] = useState(OWN);
  const [summaries, setSummaries] = useState<Record<string, Summary | undefined>>({});

  useEffect(() => watcher?.subscribe(setView), [watcher]);

  const rows = useMemo(() => buildSpaces({ home, team: left ? null : view, visits, active, summaries }), [home, left, view, visits, active, summaries]);

  const own = summaries[OWN]?.phase ?? "idle";
  useEffect(() => {
    try {
      renderer.setTerminalTitle(TITLES[own]);
    } catch {
      return;
    }
  }, [own]);

  const open = (id: string): void => {
    if (id === OWN || visits.some((visit) => visit.id === id)) {
      setActive(id);
      return;
    }
    const card = view?.sessions.find((entry) => entry.room === id);
    if (card === undefined || team === null) {
      return;
    }
    setVisits((current) => [...current, { id, card, client: connect(card, team) }]);
    setActive(id);
  };

  const close = (id: string): void => {
    setVisits((current) => current.filter((visit) => visit.id !== id));
    setActive((current) => (current === id ? OWN : current));
  };

  const summary = (id: string) => (next: Summary) => setSummaries((current) => (current[id]?.phase === next.phase ? current : { ...current, [id]: next }));

  const conflicts = useMemo(() => ownConflicts(left ? null : view), [left, view]);
  const leave =
    team === null || leaveOnRelay === undefined
      ? undefined
      : {
          owner: team.profile.member.role === "owner",
          run: async (): Promise<void> => {
            await leaveOnRelay(team);
            watcher?.stop();
            setVisits([]);
            setActive(OWN);
            setLeft(true);
          },
        };
  // Everyone else who shares a session; a name that has several says which one after a colon.
  const askTargets = useMemo<AskTarget[]>(() => {
    const others = team === null || left ? [] : (view?.sessions ?? []).filter((card) => card.owner_id !== team.profile.member.id);
    return others.map((card) => ({
      name: others.filter((other) => other.owner === card.owner).length > 1 ? `${card.owner}:${card.repo}` : card.owner,
      detail: `${card.repo}${card.branch === null ? "" : ` · ${card.branch}`} · ${card.status}`,
    }));
  }, [team, left, view]);
  const ask =
    team === null
      ? undefined
      : async (target: string, request: { focus: string | null; update: boolean }, progress: (text: string) => void) => {
          const card = pickTeamSession(view?.sessions ?? [], team.profile.member.id, target);
          return askTeammate(connect(card, team), request, { from: card.owner, onProgress: progress });
        };
  const shared = {
    onAsk: ask,
    askTargets,
    spaces: rows,
    teamName: team === null ? null : (view?.name ?? null),
    teamError: team === null ? null : (view?.error ?? null),
    onOpenSpace: open,
    onLeaveTeam: leave,
  };
  const inviteTeam =
    team !== null && team.profile.member.role === "owner"
      ? async (): Promise<string> => teamJoinCommand(team.profile, (await createTeamInvite(team)).code)
      : undefined;
  const change = (next: Settings): void => {
    setSettings(next);
    app.onSettings?.(next);
  };

  return (
    <>
      <App {...app} {...shared} onInviteTeam={inviteTeam} onShareHost={team === null ? undefined : shareHost} conflicts={conflicts} settings={settings} onSettings={change} active={active === OWN} onSummary={summary(OWN)} />
      {visits.map((visit) => (
        <App
          key={visit.id}
          {...shared}
          client={visit.client}
          room={visit.id}
          version={app.version}
          guestLink={null}
          settings={settings}
          onSettings={change}
          viewing={visit.card.owner}
          onGiveBriefing={(briefing) => app.client.send({ type: "briefing.import", ...briefing, source: visit.card.owner })}
          active={active === visit.id}
          onSummary={summary(visit.id)}
          onClose={() => close(visit.id)}
          onQuit={() => close(visit.id)}
        />
      ))}
    </>
  );
}
