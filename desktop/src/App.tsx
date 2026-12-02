import { preferences } from "~/state/preferences";
import { t, useLang } from "~/i18n";
import { AlertTriangleIcon, ArrowRightIcon, BotIcon, ChevronRightIcon, FolderPlusIcon, LinkIcon, PanelLeftOpenIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MissionControl } from "./components/MissionControl";
import { QuickPrompt } from "./components/QuickPrompt";
import { respond, waitingCount, type Card } from "./state/mission";
import { useMissionTargets } from "./state/missionBridge";
import { AppSidebar, type Project } from "./components/AppSidebar";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Backdrop } from "./components/Backdrop";
import { useStoredWidth } from "./components/ResizeHandle";
import { useAppearance } from "./state/appearance";
import { LogoMark } from "./components/LogoMark";
import { SessionView } from "./components/SessionView";
import { StartingView } from "./components/StartingView";
import { forgetParked } from "./session/useSession";
import { JoinDialog } from "./components/JoinDialog";
import { addJoined, connectLink, leaveJoined, updateJoined, useJoined } from "./state/joined";
import { ProviderLogo } from "./components/ProviderLogo";
import { Intro, introSeen } from "./components/Intro";
import { UsageNotice } from "./components/UsageNotice";
import { firstRunDone } from "./lib/analytics";
import { Onboarding } from "./components/setup/Onboarding";
import { Settings, type Section as SettingsSection } from "./components/setup/Settings";
import { TelegramMark, useTelegram } from "./components/TelegramDialog";
import { Avatar } from "./components/chat/Timeline";
import { MyAvatar } from "./components/MyAvatar";
import { cn } from "./lib/utils";
import { markOnboarded, onboarded, useSetup } from "./state/setup";
import { shareDefault, type Share } from "./state/share";
import { tunnelKind, useStartingTunnel, useTunnelStatus } from "./state/tunnel";
import { SetupContext } from "./state/context";
import { Button } from "./components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "./components/ui/dialog";
import { Spinner } from "./components/ui/spinner";
import { familyOf, forgetBranch, parentOf, useBranchNotes, type Lineage } from "./lib/branches";
import type { VersionSession } from "./lib/versions";
import { agoPhrase, desktop, folderName, reason, type Hosted, type SavedSession, type TunnelKind, type TelegramStatus, type TrayAction } from "./platform";

const FOLDERS_KEY = "plural.desktop.folders";

function savedFolders(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function rememberFolder(folder: string): void {
  try {
    localStorage.setItem(FOLDERS_KEY, JSON.stringify([folder, ...savedFolders().filter((item) => item !== folder)].slice(0, 30)));
  } catch {
    // The list of folders is a convenience; the saved sessions still name theirs.
  }
}

export function App() {
  // The whole tree re-renders in the new language when it changes.
  useLang();
  const [me, setMe] = useState<{ name: string; platform: string } | null>(null);
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const [hosted, setHosted] = useState<Hosted[]>([]);
  const [folders, setFolders] = useState<string[]>(savedFolders);
  const [active, setActive] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const [starting, setStarting] = useState<{ folder: string; room: string | null } | null>(null);
  const openingNew = useStartingTunnel(starting?.room === null ? starting.folder : null);
  const openingSaved = useTunnelStatus(starting?.room ?? null);
  const opening = openingNew ?? openingSaved;
  const [problem, setProblem] = useState<string | null>(null);
  const setup = useSetup();
  const [sidebarWidth, setSidebarWidth] = useStoredWidth("plural.desktop.sidebar", 256, 200, 420);
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try {
      return localStorage.getItem("plural.desktop.sidebar.hidden") === "1";
    } catch {
      return false;
    }
  });
  const toggleSidebar = useCallback(() => {
    setSidebarHidden((hidden) => {
      try {
        localStorage.setItem("plural.desktop.sidebar.hidden", hidden ? "0" : "1");
      } catch {
        // Only remembers the choice.
      }
      return !hidden;
    });
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [toggleSidebar]);
  const telegram = useTelegram();
  const [touring, setTouring] = useState(() => !onboarded());
  const [intro, setIntro] = useState(() => !introSeen());
  const endIntro = useCallback(() => setIntro(false), []);
  const [settings, setSettings] = useState<null | SettingsSection>(null);
  const joinedList = useJoined();
  const [joining, setJoining] = useState(false);
  const isJoined = (room: string | null) => room !== null && joinedList.some((item) => item.room === room);
  const [mission, setMission] = useState(false);
  const [quick, setQuick] = useState(false);
  const openJoined = (room: string) => {
    setSettings(null);
    setMission(false);
    setActive(room);
  };
  const leave = (room: string) => {
    leaveJoined(room);
    forgetParked(room);
    setMounted((current) => current.filter((item) => item !== room));
    if (active === room) setActive(null);
  };

  const refresh = useCallback(async () => {
    const api = desktop();
    const [list, running] = await Promise.all([api.sessions().catch(() => [] as SavedSession[]), api.hosted()]);
    setSessions(list);
    setHosted(running);
    setListed(true);
  }, []);

  useEffect(() => {
    void desktop().whoami().then(setMe);
    void refresh();
    // A window nobody looks at does not need a Python process every 15 s.
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15_000);
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);

  const branchNotes = useBranchNotes();
  const lineage = useMemo<Lineage[]>(
    () =>
      sessions.map((session) => ({
        room: session.room,
        title: !session.title || session.title.startsWith("(no prompt") ? t("New session") : session.title,
        updatedAt: session.updated_at,
        createdAt: session.created_at,
        parent: parentOf(session.room, session.forked_from, branchNotes),
      })),
    [sessions, branchNotes],
  );
  const parents = useMemo(() => new Map(lineage.map((entry) => [entry.room, entry.parent])), [lineage]);
  // What each session was forked from and where: an edited prompt's versions.
  const versions = useMemo<VersionSession[]>(
    () =>
      sessions.map((session) => {
        const note = branchNotes[session.room];
        return {
          room: session.room,
          parent: parents.get(session.room) ?? null,
          before: session.forked_before ?? note?.before ?? null,
          anchor: note?.anchor ?? null,
          createdAt: session.created_at,
          // A plain branch sends nothing again: it is a branch of the session, not a version of a prompt.
          branch: note !== undefined && !note.edit && !note.retry,
        };
      }),
    [sessions, parents, branchNotes],
  );

  const projects = useMemo<Project[]>(() => {
    const byFolder = new Map<string, Project>();
    const project = (folder: string) => {
      let found = byFolder.get(folder);
      if (found === undefined) {
        found = { folder, threads: [] };
        byFolder.set(folder, found);
      }
      return found;
    };
    folders.forEach(project);
    const running = new Set(hosted.map((entry) => entry.room));
    const joinedRooms = new Set(joinedList.map((item) => item.room));
    for (const session of sessions) {
      if (session.workspace === null || joinedRooms.has(session.room)) continue;
      project(session.workspace).threads.push({
        room: session.room,
        title: !session.title || session.title.startsWith("(no prompt") ? "New session" : session.title,
        updatedAt: session.updated_at,
        running: running.has(session.room),
        starting: starting?.room === session.room,
        people: session.people,
        parent: parents.get(session.room) ?? null,
      });
    }
    for (const entry of hosted) {
      const list = project(entry.folder).threads;
      if (!list.some((thread) => thread.room === entry.room)) {
        list.unshift({ room: entry.room, title: "New session", updatedAt: new Date().toISOString(), running: true, starting: false, people: 1, parent: branchNotes[entry.room]?.parent ?? null });
      }
    }
    const latest = (item: Project) => item.threads.reduce((max, thread) => (thread.updatedAt > max ? thread.updatedAt : max), "");
    return [...byFolder.values()].sort((a, b) => latest(b).localeCompare(latest(a)));
  }, [folders, sessions, hosted, starting, joinedList, parents, branchNotes]);

  // The app is for working together, so its sessions go through the relay unless told otherwise.
  // `quiet` leaves the error to the caller (the tunnel dialog shows it in place); answers it either way.
  const start = async (folder: string, resume: string | null, share: Share = shareDefault(), kind: TunnelKind = tunnelKind(), quiet = false): Promise<string | null> => {
    if (!quiet) {
      setSettings(null);
      setMission(false);
      setProblem(null);
    }
    setStarting({ folder, room: resume });
    try {
      const entry = await desktop().start(folder, resume, share, share === "tunnel" ? kind : null);
      // Starting one may have closed the oldest to stay within the relay's limit.
      setHosted(await desktop().hosted());
      setActive(entry.room);
      rememberFolder(folder);
      setFolders(savedFolders());
      void refresh();
      // The session started, but its tunnel did not reach the internet: say why.
      return entry.tunnel?.state === "closed" ? (entry.tunnel.error ?? "the tunnel closed") : null;
    } catch (error) {
      if (!quiet) setProblem(reason(error));
      // A failed start may still have stopped what ran before.
      setHosted(await desktop().hosted());
      return reason(error);
    } finally {
      setStarting(null);
    }
  };

  const openFolder = async () => {
    const picked = await desktop().pickFolder();
    if (picked === null) return;
    rememberFolder(picked.folder);
    setFolders(savedFolders());
    await start(picked.folder, null);
  };

  const open = async (folder: string, room: string): Promise<void> => {
    setSettings(null);
    setMission(false);
    if (hosted.some((entry) => entry.room === room)) {
      // A transition: the sidebar answers the click at once, the session's layout follows.
      startTransition(() => setActive(room));
      return;
    }
    await start(folder, room);
  };

  const stop = async (room: string) => {
    await desktop().stop(room);
    setHosted((current) => current.filter((item) => item.room !== room));
    if (active === room) setActive(null);
    void refresh();
  };

  const [deleting, setDeleting] = useState<{ room: string; title: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const remove = async (room: string) => {
    setDeleteBusy(true);
    try {
      await desktop().deleteSession(room);
      setHosted((current) => current.filter((item) => item.room !== room));
      setMounted((current) => current.filter((item) => item !== room));
      if (active === room) setActive(null);
      forgetBranch(room);
      forgetParked(room);
      setDeleting(null);
      void refresh();
    } catch (error) {
      setProblem(reason(error));
      setDeleting(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  const askDelete = (room: string) => (preferences().confirmDelete ? setDeleting({ room, title: titleOf(room) }) : void remove(room));

  // Sessions opened in this window stay connected, so moving between them is instant.
  const [mounted, setMounted] = useState<string[]>([]);
  useEffect(() => {
    if (active !== null && hosted.some((entry) => entry.room === active)) void desktop().touch(active);
  }, [active]);
  // One pass, so a session list that lands late (a branch just started) cannot drop the open one.
  useEffect(() => {
    const live = (room: string) => hosted.some((entry) => entry.room === room) || joinedList.some((item) => item.room === room);
    setMounted((current) => {
      const kept = current.filter(live);
      return active !== null && live(active) && !kept.includes(active) ? [...kept, active] : kept.length === current.length ? current : kept;
    });
  }, [active, hosted, joinedList]);
  const titleOf = (room: string) => {
    const raw = sessions.find((entry) => entry.room === room)?.title ?? "";
    return !raw || raw.startsWith("(no prompt") ? "New session" : raw;
  };

  useEffect(
    () =>
      desktop().onMenu((action) => {
        if (action === "new-session") {
          const folder = projects[0]?.folder;
          if (folder) void start(folder, null);
          else void openFolder();
        } else if (action === "join-session") {
          setJoining(true);
        }
      }),
    [projects],
  );

  // Mission control, the tray and the quick prompt watch every session this app hosts or joined.
  const cards = useMissionTargets({ hosted, joined: joinedList, sessions, me: me?.name ?? "" });
  const waiting = waitingCount(cards);
  const openCard = (card: Card) => {
    if (card.kind === "joined") openJoined(card.room);
    else void open(hosted.find((entry) => entry.room === card.room)?.folder ?? "", card.room);
  };
  const missionAction = useRef<(action: string, detail?: unknown) => void>(() => undefined);
  missionAction.current = (action, detail) => {
    if (action === "mission") {
      setSettings(null);
      setMission((shown) => !shown);
    } else if (action === "quick-prompt") {
      setQuick(true);
    } else if (action === "tray") {
      const picked = detail as TrayAction;
      if (picked.action === "mission") setMission(true);
      else if (picked.action === "quick") setQuick(true);
      else if (picked.action === "open") {
        const card = cards.find((item) => item.room === picked.room);
        if (card) openCard(card);
      } else if (picked.action === "allow" || picked.action === "allow-read" || picked.action === "reject") void respond(picked.room, picked.id, picked.action === "allow" ? "once" : picked.action === "allow-read" ? "read" : "reject").catch((error: unknown) => setProblem(reason(error)));
    }
  };
  useEffect(() => desktop().onMenu((action, detail) => missionAction.current(action, detail)), []);

  const current = hosted.find((entry) => entry.room === active) ?? null;
  // A session asked for that is not running yet (new, or a saved one): its view is on screen at once,
  // whatever was open before.
  const newOne = starting !== null && (starting.room === null || !hosted.some((entry) => entry.room === starting.room)) && !mission && settings === null;
  const showingJoined = !newOne && isJoined(active) && active !== null && mounted.includes(active);

  // Without the engine nothing runs, so its step shows until it is there, tour or not.
  const needsEngine = !setup.loading && setup.engine !== null && !setup.engine.installed;
  if (touring || needsEngine) {
    return (
      <div className="h-full bg-background">
        <Onboarding
          setup={setup}
          telegram={telegram}
          onFinish={() => {
            markOnboarded(true);
            setTouring(false);
            firstRunDone();
          }}
          onOpenFolder={() => void openFolder()}
        />
        {intro ? <Intro onDone={endIntro} /> : null}
        <UsageNotice firstRunOver={false} />
      </div>
    );
  }

  const agent = setup.catalog?.presets.find((preset) => preset.id === setup.catalog?.current.preset) ?? null;

  return (
    <SetupContext.Provider value={setup}>
    {intro ? <Intro onDone={endIntro} /> : null}
    <div className="flex h-full bg-sidebar">
      {sidebarHidden ? (
        <div className={cn("drag-region flex shrink-0 flex-col items-center gap-1 pt-2", me?.platform === "darwin" ? "w-[5.5rem] pt-11" : "w-12")}>
          <Button size="icon-sm" variant="ghost" className="no-drag" title="Show the sidebar (⌘B)" onClick={toggleSidebar}>
            <PanelLeftOpenIcon />
          </Button>
        </div>
      ) : (
      <AppSidebar
        width={sidebarWidth}
        onWidth={setSidebarWidth}
        onCollapse={toggleSidebar}
        projects={projects}
        loading={!listed}
        pending={starting !== null && starting.room === null ? starting.folder : null}
        active={active}
        name={me?.name ?? ""}
        mac={me?.platform === "darwin"}
        account={setup.account}
        telegram={telegram}
        onSettings={(section) => setSettings(section ?? "general")}
        mission={{ open: mission, waiting, onToggle: () => setMission((shown) => !shown) }}
        joined={joinedList.map((item) => ({ room: item.room, host: item.host, seenAt: item.seenAt }))}
        onJoin={() => setJoining(true)}
        onOpenJoined={openJoined}
        onLeave={leave}
        onOpenFolder={() => void openFolder()}
        onNewSession={(folder) => void start(folder, null)}
        onOpen={open}
        onStop={(room) => void stop(room)}
        onDelete={(room) => askDelete(room)}
      />
      )}
      <main className="relative my-2 me-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-sm/5 surface-grain">
        {problem !== null ? (
          <div className="mx-auto mt-3 flex w-full max-w-(--chat-content-max-width) items-start gap-2 rounded-xl border border-destructive/30 bg-error-surface px-3 py-2 text-sm text-destructive-foreground">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 flex-1 whitespace-pre-wrap">{problem}</span>
            <button type="button" className="text-xs underline" onClick={() => setProblem(null)}>
              Dismiss
            </button>
          </div>
        ) : null}
        {mission ? (
          <MissionControl
            mac={me?.platform === "darwin"}
            onClose={() => setMission(false)}
            onOpen={openCard}
            onOpenFolder={() => void openFolder()}
            onJoin={() => setJoining(true)}
            onQuickPrompt={() => setQuick(true)}
          />
        ) : null}
        {settings !== null ? (
          <Settings
            setup={setup}
            telegram={telegram}
            initial={settings}
            onClose={() => setSettings(null)}
            onRunSetup={() => {
              markOnboarded(false);
              setSettings(null);
              setTouring(true);
            }}
          />
        ) : null}
        {mounted.map((room) => {
          const entry = hosted.find((item) => item.room === room);
          const guest = entry === undefined ? joinedList.find((item) => item.room === room) : undefined;
          if (guest !== undefined) {
            return (
              <div key={room} className={active === room && !mission && !newOne ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <ErrorBoundary>
                  <SessionView
                    source={{ kind: "joined", room, link: connectLink(guest) }}
                    title={guest.host ? `${guest.host}'s session` : "Joined session"}
                    name={guest.name || me?.name || "guest"}
                    onStop={() => leave(room)}
                    onShare={() => undefined}
                    onTunnel={async () => null}
                    onRestart={async () => undefined}
                    onDelete={() => leave(room)}
                    onLeave={() => leave(room)}
                    onHost={(host) => updateJoined(room, { host, seenAt: Date.now() })}
                    onOpenSettings={() => setSettings("ai")}
                    onClosed={(text) => {
                      leave(room);
                      setProblem(text);
                    }}
                  />
                </ErrorBoundary>
              </div>
            );
          }
          if (entry === undefined) return null;
          // Mission control covers the session; hide it so its side panels do not show through.
          const shown = active === room && !mission && !newOne;
          return (
            <div key={room} className={shown ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <ErrorBoundary>
                <SessionView
                  source={{ kind: "hosted", hosted: entry }}
                  title={titleOf(room)}
                  name={me?.name ?? "host"}
                  onStop={() => void stop(room)}
                  onShare={() => void start(entry.folder, room, "relay")}
                  onTunnel={(kind) => start(entry.folder, room, "tunnel", kind, true)}
                  onRestart={async () => {
                    await desktop().stop(room);
                    await start(entry.folder, room, entry.share, entry.tunnel?.kind);
                  }}
                  onDelete={() => askDelete(room)}
                  onOpenSettings={() => setSettings("ai")}
                  onClosed={(text) => {
                    setProblem(text);
                    if (active === room) setActive(null);
                  }}
                  family={familyOf(room, lineage, branchNotes)}
                  onOpenSession={(other) => open(sessions.find((item) => item.room === other)?.workspace ?? entry.folder, other)}
                  onBranched={(made) => start(entry.folder, made, entry.share, entry.tunnel?.kind, true)}
                  versions={versions}
                  active={shown}
                />
              </ErrorBoundary>
            </div>
          );
        })}
        {showingJoined || (!newOne && current !== null && mounted.includes(current.room)) ? null : starting !== null && (current === null || newOne) ? (
          <StartingView room={starting.room} folderName={folderName(starting.folder)} note={opening?.state === "starting" ? t("Opening a {tool} tunnel…", { tool: opening.kind }) : null} />
        ) : (
          <Welcome
            agent={agent === null ? null : { id: agent.id, label: agent.label, ready: agent.readiness.state === "ready" }}
            account={setup.account}
            telegram={telegram}
            recent={sessions
              .filter((entry) => entry.workspace !== null && entry.prompts > 0)
              .slice(0, 3)
              .map((entry) => ({ room: entry.room, folder: entry.workspace!, title: entry.title, updatedAt: entry.updated_at }))}
            onOpenFolder={() => void openFolder()}
            onJoin={() => setJoining(true)}
            onOpen={open}
            onSettings={(section) => setSettings(section)}
          />
        )}
      </main>
      <UsageNotice firstRunOver />
      <QuickPrompt open={quick} preferred={active} onClose={() => setQuick(false)} onOpen={openCard} />
      <JoinDialog
        open={joining}
        onOpenChange={setJoining}
        name={me?.name ?? ""}
        joinedRooms={joinedList.map((item) => item.room)}
        onJoin={(read, name) => {
          addJoined(read.link, name);
          setJoining(false);
          setProblem(null);
          openJoined(read.link.room);
        }}
      />
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && !deleteBusy && setDeleting(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this session for everyone?</DialogTitle>
            <DialogDescription>
              “{deleting?.title}” ends for everyone in it, and its history is removed from this computer. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleteBusy} onClick={() => setDeleting(null)}>
              Keep it
            </Button>
            <Button variant="destructive" disabled={deleteBusy} onClick={() => deleting && void remove(deleting.room)}>
              {deleteBusy ? <Spinner size="sm" /> : <Trash2Icon />} Delete for everyone
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
    </SetupContext.Provider>
  );
}

interface Recent {
  room: string;
  folder: string;
  title: string;
  updatedAt: string;
}

function Welcome({
  agent,
  account,
  telegram,
  recent,
  onOpenFolder,
  onJoin,
  onOpen,
  onSettings,
}: {
  agent: { id: string; label: string; ready: boolean } | null;
  account: { linked: boolean; email: string | null } | null;
  telegram: TelegramStatus | null;
  recent: Recent[];
  onOpenFolder: () => void;
  onJoin: () => void;
  onOpen: (folder: string, room: string) => void;
  onSettings: (section: "ai" | "connectors" | "account" | "sharing") => void;
}) {
  const share = shareDefault();
  const { wallpaper } = useAppearance();
  return (
    <div className="@container relative h-full min-h-0 overflow-y-auto">
      {wallpaper === "none" ? <div className="pixel-grid" /> : <Backdrop />}
      <div className="drag-region absolute inset-x-0 top-0 h-(--workspace-topbar-height)" />
      <div className="relative flex min-h-full">
      <div className="relative m-auto grid w-full max-w-5xl grid-cols-1 items-center gap-8 px-7 py-8 @xl:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] @4xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] @2xl:gap-10">
        <section className="flex min-w-0 flex-col gap-5 dark:[text-shadow:0_1px_14px_rgb(0_0_0/55%)]">
          <LogoMark className="size-10 text-foreground" />
          <div className="space-y-3">
            <h1 className="text-3xl font-bold leading-[1.05] text-foreground @4xl:text-4xl">
              {t("What are we")}
              <br />
              <span className="text-foreground/60">{t("building today?")}</span>
            </h1>
            <p className="max-w-[44ch] text-sm leading-relaxed text-pretty text-foreground/80">{t("Open a project to host a session, or join one with the link a teammate sent. Everyone prompts the same agent.")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="lg" className="no-drag h-10 rounded-xl px-5" onClick={onOpenFolder}>
              <FolderPlusIcon /> {t("Open a project folder")}
            </Button>
            <Button size="lg" variant="outline" className="no-drag h-10 rounded-xl px-4" onClick={onJoin}>
              <LinkIcon /> {t("Join with a link")}
            </Button>
          </div>
          {recent.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-xs font-medium text-foreground/70">{t("Continue where you left off")}</p>
              {recent.map((item) => (
                <button
                  key={item.room}
                  type="button"
                  onClick={() => onOpen(item.folder, item.room)}
                  className="group flex min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors duration-150 outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Avatar name={item.room} className="size-7" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{item.title}</span>
                    <span className="block truncate text-2xs text-foreground/60">
                      {folderName(item.folder)} · {agoPhrase(item.updatedAt)}
                    </span>
                  </span>
                  <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
                </button>
              ))}
            </div>
          ) : null}
        </section>
        <aside className="flex min-w-0 flex-col gap-2 self-center">
          <p className="px-1 text-xs font-medium text-foreground/70">{t("This computer")}</p>
          <div className="flex flex-col divide-y divide-foreground/8 overflow-hidden rounded-2xl bg-card/70 ring-1 ring-foreground/10 shadow-[inset_0_1px_1px_rgb(255_255_255/8%),0_20px_50px_-20px_rgb(0_0_0/60%)] backdrop-blur-xl">
            <StatusRow
              icon={agent ? <ProviderLogo id={agent.id} label={agent.label} size={28} /> : <BotIcon className="size-5" />}
              title={agent ? agent.label : "Pick an AI"}
              note={agent ? (agent.ready ? "Runs new sessions" : "Needs setting up") : "Claude Code, Codex, API keys…"}
              tone={agent?.ready ? "ok" : "warn"}
              onClick={() => onSettings("ai")}
            />
            <StatusRow
              icon={<MyAvatar seed={account?.email ?? "you"} className="size-7" />}
              title={account?.linked ? (account.email ?? "Signed in") : "Not signed in"}
              note={account?.linked ? "Plural account" : "Sign in to share through the relay"}
              tone={account?.linked ? "ok" : "warn"}
              onClick={() => onSettings("account")}
            />
            <StatusRow
              icon={<TelegramMark className="size-7" />}
              title="Telegram"
              note={telegram?.state === "on" ? `@${telegram.bot}` : "Prompt sessions from chat"}
              tone={telegram?.state === "on" ? "ok" : "off"}
              onClick={() => onSettings("connectors")}
            />
            <StatusRow
              icon={<span className="flex size-7 items-center justify-center rounded-full bg-accent text-foreground"><UsersIcon className="size-4" /></span>}
              title={share === "relay" ? "Relay sharing" : share === "tunnel" ? "Tunnel sharing" : "This computer only"}
              note={share === "relay" ? "Invites work anywhere" : share === "tunnel" ? t("Through {tool}", { tool: tunnelKind() }) : "Invites work here only"}
              tone="ok"
              onClick={() => onSettings("sharing")}
            />
          </div>
        </aside>
      </div>
      </div>
    </div>
  );
}

function StatusRow({ icon, title, note, tone, onClick }: { icon: React.ReactNode; title: string; note: string; tone: "ok" | "warn" | "off"; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="no-drag group flex min-w-0 items-center gap-3 px-3 py-2.5 text-left transition hover:bg-accent/60">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{t(title)}</span>
        <span className="block truncate text-2xs text-muted-foreground">{t(note)}</span>
      </span>
      <span className={cn("size-1.5 shrink-0 rounded-full", tone === "ok" ? "bg-success" : tone === "warn" ? "bg-warning" : "bg-muted-foreground/40")} />
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5" />
    </button>
  );
}
