import { notify, preferences } from "~/state/preferences";
import { report, resolve } from "~/state/problems";
import { remember, remembered } from "~/lib/remembered";
import { beep } from "~/lib/alert";
import { t, useLang } from "~/i18n";
import { ArrowRightIcon, BotIcon, ChevronRightIcon, FolderPlusIcon, LinkIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { lazy, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QuickPrompt } from "./components/QuickPrompt";
import { respond, waitingCount, type Card } from "./state/mission";
import { useHomes } from "./state/roomHomes";
import { useMissionTargets } from "./state/missionBridge";
import { useAgentSounds } from "./state/agentSounds";
import { AppSidebar, type Project } from "./components/AppSidebar";
import type { HubAsk, Shareable } from "./components/HubDialogs";
import { OrgFace, OrgRail } from "./components/OrgRail";
import { railTrouble, showsRail } from "./lib/orgRail";
import { OrgSidebar, UserPanel, type HereSession } from "./components/OrgSidebar";
import { SidebarFooter } from "./components/SidebarFooter";
import { BackButton, PhoneBack } from "./components/PhoneBack";
import { NewSessionDialog, type NewSession } from "./components/NewSessionDialog";
import { placeOf, useViewHistory, type Place } from "./lib/viewHistory";
import { usePhone, usePhoneBack } from "./lib/device";
import { SkipLink } from "./components/SkipLink";
import { WindowBar } from "./components/WindowBar";
import { SearchPalette } from "./components/SearchPalette";
import { TitleActivity, type BellTab } from "./components/TitleActivity";
import { canShare, hub, useAccountName, useInbox, useOrganization, useOrganizations, wayIn, usePluralOn } from "./state/hub";
import { useInboxAlerts } from "./state/useInboxAlerts";
import { useTaskFollow } from "./state/useTaskFollow";
import { RoomAccounts, roomAccounts } from "./components/chat/Timeline";
import { useRuleRunner } from "./state/useRuleRunner";
import { useChat, useOrgChat } from "./state/chat";
import { useNavKeys } from "./session/useNavKeys";
import { SHORTCUTS } from "./lib/shortcuts";
import { useShortcuts, useShortcutKeys, useShortcutSync } from "./state/shortcuts";
import { ChannelChat } from "./components/hub/ChannelChat";
import { ContextTarget, ConversationFace, conversationName } from "./components/hub/DirectMessages";
import { asShown, nameOf, OrgProfiles } from "./components/hub/people";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Backdrop } from "./components/Backdrop";
import { useStoredWidth } from "./components/ResizeHandle";
import { useAppearance } from "./state/appearance";
import { LogoMark } from "./components/LogoMark";
import { SessionView } from "./components/SessionView";
import { StartingView } from "./components/StartingView";
import { BrowserLayer } from "./components/browser/BrowserLayer";
import { channelCovers, SessionSlot } from "./components/SessionSlot";
import { ListSkeleton } from "./components/ui/skeleton";
import { forgetParked } from "./session/useSession";
import { forgetEdits } from "./state/fileEdits";
import { JoinDialog } from "./components/JoinDialog";
import { ContinueDialog } from "./components/ContinueDialog";
import { OrgInviteDialog } from "./components/hub/OrgInviteDialog";
import { CloneDialog, GithubMark } from "./components/CloneDialog";
import { pendingPairing } from "./shell/computers";
import { openReport } from "./state/bugReport";
import { addJoined, connectLink, joined, leaveJoined, trustHost, updateJoined, useJoined } from "./state/joined";
import { joinedTitle } from "./state/joinedTitle";
import { DaemonError, parseLink, taskStart, type ChannelFile, type ChatMessage, type ForeignSession, type SharedRoom, type StartedRoom, type TeamTask } from "@plural/client";
import { channelToOpen, rememberChannel } from "./lib/lastChannel";
import { hostOf, sharedOnLoad, withoutShared } from "./lib/joinLink";
import { continuedBy } from "./lib/continueLink";
import { askForApp } from "./lib/openInApp";
import { forgetInvite, holdInvite, invitedBy, pendingInvite } from "./lib/orgInvite";
import { forgetRoom, linkOf, rememberName, savedName, savedRooms, type SavedRoom } from "./lib/saved";
import { ProviderLogo } from "./components/ProviderLogo";
import { FolderSessions, type FolderPast } from "./components/FolderSessions";
import { foreignAgent } from "./lib/foreign-agents";
import { firstWindow, markSeen, visitOf } from "./lib/firstWindow";
import { finishLesson, firstLesson, lessonAfter, LESSONS, lessonsDone, LessonPlace, lessonsFor, type Lesson, type Place as LessonArea } from "./lib/lessons";
import { DEMO_ACCOUNT, DEMO_BUSY_ORGANIZATIONS, DEMO_ORGANIZATIONS, demoCards, demoHomes, demoJoined, demoOrganization, demoPreview } from "./lib/demo";
import { showFixedCards } from "./state/mission";
import { noteHomes } from "./state/roomHomes";
import { UpdateNotice } from "./components/UpdateNotice";
import { UsageNotice } from "./components/UsageNotice";
import { firstRunDone, useOpened } from "./lib/analytics";
import type { Section as SettingsSection } from "./components/setup/Settings";
import { Avatar } from "./components/chat/Timeline";
import { MyAvatar } from "./components/MyAvatar";
import { fileLink, fixPrompt } from "./lib/files";
import { wordsOf } from "./lib/stickers";
import { fileProblem, TeamFilesContext, type TeamFiles } from "./components/hub/files/parts";
import { sendOnce } from "./state/inboxRun";
import { cn } from "./lib/utils";
import { hasOwnScreen, needsEngine, notReady, unknownYet, useSetup } from "./state/setup";
import { canonicalFolder, deleteSession, isForeign, listForeign, listForeignIn, listHosted, listedUnder, requireSharing, toHosted, withFolder, listSessions, rememberedSessions, rememberFolderId, rememberSessions, readTaskIn, roomsToEnd, startMakingRoom, startRoom, stopRoom, takeTaskIn, touch } from "./state/rooms";
import { handoverNote, sendTaskStart } from "./state/taskRun";
import { OpenTask } from "./components/hub/tasks/AgentTasks";
import { OpenPlace } from "./components/OpenPlace";
import type { OutsidePlace } from "./lib/appPlace";
import { taskProblem } from "./components/hub/tasks/parts";
import { lastRoomOf, type TaskMode } from "./lib/tasks";
import { SetupContext } from "./state/context";
import { Button } from "./components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "./components/ui/dialog";
import { Spinner } from "./components/ui/spinner";
import { familyOf, forgetBranch, parentOf, useBranchNotes, type Lineage } from "./lib/branches";
import type { VersionSession } from "./lib/versions";
import { forgetVisit, noteWork, seenNow, useVisits, visit } from "./state/roomVisits";
import { roomState, waitsForMe, workObserved } from "./lib/roomState";
import { RoomSwitcher, type SwitchRoom } from "./components/RoomSwitcher";
import { agoPhrase, shell, folderName, reason, type Hosted, type SavedSession, type TrayAction } from "./platform";

const FOLDERS_KEY = "plural.desktop.folders";
const ORG_KEY = "plural.desktop.org";

// Settings is not part of the common startup path. Loading it on demand keeps its
// forms and provider integrations out of the desktop shell.
const Settings = lazy(() => import("./components/setup/Settings").then((module) => ({ default: module.Settings })));
// Panels that open on demand. ContextPanel alone carries the whole page editor.
const MissionControl = lazy(() => import("./components/MissionControl").then((module) => ({ default: module.MissionControl })));
const HubDialogs = lazy(() => import("./components/HubDialogs").then((module) => ({ default: module.HubDialogs })));
const InboxPanel = lazy(() => import("./components/hub/InboxDialog").then((module) => ({ default: module.InboxPanel })));
const ContextPanel = lazy(() => import("./components/hub/ContextPanel").then((module) => ({ default: module.ContextPanel })));
const ProfileStudio = lazy(() => import("./components/hub/ProfileStudio").then((module) => ({ default: module.ProfileStudio })));
const FirstRun = lazy(() => import("./components/setup/FirstRun").then((module) => ({ default: module.FirstRun })));
const WhatsNew = lazy(() => import("./components/setup/WhatsNew").then((module) => ({ default: module.WhatsNew })));
const SignInScreen = lazy(() => import("./components/SignInScreen").then((module) => ({ default: module.SignInScreen })));
const Guide = lazy(() => import("./components/Guide").then((module) => ({ default: module.Guide })));
// Dev only: `?tour` opens the workspace and its first lesson without an engine, to look at it in a browser.
// `?demo` does the same with a busy account and no lesson (lib/demo.ts).
const tourPreview = (import.meta.env.DEV && new URLSearchParams(location.search).has("tour")) || demoPreview;
if (demoPreview) {
  showFixedCards(demoCards());
  for (const [organization, rooms] of demoHomes()) noteHomes(organization, rooms);
}

function DeferredScreen() {
  return (
    <div aria-busy="true" className="fixed inset-0 z-50 grid place-items-center bg-black/40">
      <Spinner />
    </div>
  );
}

function savedOrganization(): string | null {
  try {
    return localStorage.getItem(ORG_KEY);
  } catch {
    return null;
  }
}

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

/** What went wrong in the app, shown in the stack at the bottom right. Clearing is the stack's own: a
 * problem goes by itself or when closed, so a call that would clear one does nothing. */
const setProblem = (text: string | null) => {
  if (text !== null) report(text);
};

export function App() {
  // The whole tree re-renders in the new language when it changes.
  useLang();
  const [me, setMe] = useState<{ name: string; platform: string } | null>(null);
  const [sessions, setSessions] = useState<SavedSession[]>(rememberedSessions);
  // Claude Code's and Codex's sessions on this computer that Plural has not continued yet.
  const [foreign, setForeign] = useState<ForeignSession[]>(() => remembered("foreign") ?? []);
  const [hosted, setHosted] = useState<Hosted[]>([]);
  const [folders, setFolders] = useState<string[]>(savedFolders);
  const [active, setActive] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const [starting, setStarting] = useState<{ folder: string; room: string | null } | null>(null);
  const realSetup = useSetup();
  const setup = useMemo(() => (tourPreview ? { ...realSetup, account: DEMO_ACCOUNT } : realSetup), [realSetup]);
  const [sidebarWidth, setSidebarWidth] = useStoredWidth("plural.desktop.sidebar", 256, 220, 420);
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
  const browser = shell().kind === "browser";
  const phone = usePhone();
  const hosts = shell().can.host;
  const [searching, setSearching] = useState(false);
  // A room link in the address, or rooms joined before: a browser with no engine can still be a guest in them.
  const [shared, setShared] = useState(() => (browser ? sharedOnLoad(window.location) : ""));
  // Another agent's session a link asks to continue ("codex:…"), as the connector gives one; "" for none.
  const [continuing, setContinuing] = useState(() => (browser ? continuedBy(window.location.hash) : ""));
  const endContinuing = () => {
    if (browser && continuedBy(window.location.hash) !== "") window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setContinuing("");
  };
  // An organization's invite is answered from the page itself, before any engine is set up. A room hosted from here
  // is remembered too, and makes nobody a guest.
  const [guest, setGuest] = useState(() => browser && (shared !== "" || continuing !== "" || pendingInvite() !== null || joined().length > 0 || savedRooms().some((saved) => !sessions.some((session) => session.room === saved.room))));
  // In a browser with accounts the engine is asked for only by whoever wants to run sessions here: channels need none.
  const optionalEngine = browser && shell().can.hub;
  const [settingUp, setSettingUp] = useState(false);
  const setUpHere = () => {
    if (!optionalEngine) return setGuest(false);
    shell().lookForEngine();
    setSettingUp(true);
    void setup.refresh();
  };
  // Whether this version's first window is still to be shown (lib/firstWindow.ts).
  const [firstVisit, setFirstVisit] = useState(() => (tourPreview ? "seen" : visitOf()));
  // Set up and nothing left to ask: should the engine stop later, its window does not come back by itself.
  const setUpOver = settingUp && !notReady(setup.engine) && firstVisit === "seen";
  useEffect(() => {
    if (setUpOver) setSettingUp(false);
  }, [setUpOver]);
  const firstRunOver = () => {
    if (firstVisit === "seen") return;
    markSeen();
    setFirstVisit("seen");
    firstRunDone();
  };
  // The lesson shown on the app now, started from Settings.
  const [lessonAt, setLessonAt] = useState<{ place: LessonArea } | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(tourPreview && !demoPreview ? LESSONS[0]! : null);
  // A pairing link in the address (kept by `takePairing`) lands on the page that finishes it.
  const [settings, setSettings] = useState<null | SettingsSection>(() => (shell().can.remote && pendingPairing() !== null ? "computers" : null));
  // The organization the page of plans opens on; null: the first one paid for.
  const [plansOf, setPlansOf] = useState<string | null>(null);
  const joinedList = useJoined();
  const [joining, setJoining] = useState(shared !== "");
  const clearShared = () => {
    if (browser && sharedOnLoad(window.location) !== "") window.history.replaceState(null, "", withoutShared(window.location));
    setShared("");
  };
  // An organization's invite this tab was opened with, kept across signing in, or one a `plural://` link brought.
  const [invited, setInvited] = useState(pendingInvite);
  // Signed in for the sake of an invite: back to it, rather than to Settings with the invite behind them.
  const linked = setup.account?.linked === true;
  // A browser also waits for a computer that answers but is not signed in: rooms cannot start without it.
  const engineMissing = browser && notReady(setup.engine);
  useEffect(() => {
    if (linked && pendingInvite() !== null) setSettings((open) => (open === "account" ? null : open));
  }, [linked]);
  const endInvite = () => {
    forgetInvite();
    setInvited(null);
  };
  // Whoever has the app is offered the link there; this page stays for whoever does not.
  useEffect(() => {
    if (browser) askForApp({ join: shared, org: invited ?? "", session: continuing }, window.location, navigator, () => sessionStorage);
  }, []);
  // A session link a web page opened the app with (`plural://`): offered in the join form like a pasted one.
  useEffect(() => {
    const take = () =>
      void shell()
        .takeOpenedLink()
        .then((opened) => {
          if (opened === null) return;
          const code = invitedBy(opened);
          if (code !== "") {
            holdInvite(code);
            setInvited(code);
            // The invite waits while Settings is open; one just pressed is not to wait for that.
            setSettings(null);
            return;
          }
          const session = continuedBy(opened);
          if (session !== "") {
            setContinuing(session);
            setSettings(null);
            return;
          }
          const link = sharedOnLoad({ search: "", hash: `#${opened}` });
          if (link === "") return;
          setShared(link);
          setJoining(true);
        });
    // One that started the app waits for this page; one that comes later says so.
    take();
    return shell().onMenu((action) => action === "open-link" && take());
  }, []);
  // A link opened over a page of the app changes only what is after `#`, which loads nothing by itself:
  // a room link, a pairing link or an organization's invite is read the way a fresh load reads it.
  useEffect(() => {
    if (!browser) return;
    const changed = () => (sharedOnLoad(window.location) !== "" || window.location.hash.startsWith("#pair=") || invitedBy(window.location.hash) !== "" || continuedBy(window.location.hash) !== "") && window.location.reload();
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const isJoined = (room: string | null) => room !== null && joinedList.some((item) => item.room === room);
  const [mission, setMission] = useState(false);
  // The channel mission control was opened for, from a channel's column of sessions.
  const [missionChannel, setMissionChannel] = useState<string | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => shell().onMenu((action, detail) => action === "full-screen" && setFullScreen(detail === true)), []);
  const [quick, setQuick] = useState(false);
  const openJoined = (room: string) => {
    setProblem(null);
    setSettings(null);
    setMission(false);
    setChatAt(null);
    setActive(room);
  };
  const unmount = (room: string) => {
    setMounted((current) => current.filter((item) => item !== room));
    if (active === room) setActive(null);
  };
  const leave = (room: string) => {
    leaveJoined(room);
    // Gone from here: Ctrl+Tab and the recent rooms in ⌘K no longer offer it.
    forgetVisit(room);
    forgetParked(room);
    unmount(room);
  };

  // The host's seat of a joined room was taken over on this computer: the same room carries on, now hosted from here.
  const tookOver = (room: string, started: StartedRoom) => {
    const entry = toHosted(started);
    setHosted((current) => [entry, ...current.filter((item) => item.room !== room)]);
    forgetParked(room);
    leaveJoined(room);
    setMounted((current) => (current.includes(room) ? current : [...current, room]));
    setActive(room);
    void refresh();
  };

  // This computer gave the host's seat away: the room goes on at the relay, where this person is a participant now.
  const handedOver = (entry: Hosted) => {
    if (entry.relayLink === null) return;
    addJoined(parseLink(entry.relayLink), me?.name || "host");
    setHosted((current) => current.filter((item) => item.room !== entry.room));
  };

  // Why the engine gave no lists the last time; the ones shown are from before that.
  const [unlisted, setUnlisted] = useState<unknown>(null);
  const refresh = useCallback(async () => {
    // A failed ask says nothing about the sessions: the last lists stay, and with them the session on screen.
    const [list, running] = await Promise.allSettled([listSessions(), listHosted()]);
    if (list.status === "fulfilled") setSessions(list.value);
    if (running.status === "fulfilled") setHosted(running.value);
    if (list.status === "fulfilled" && running.status === "fulfilled") rememberSessions(list.value);
    setUnlisted(list.status === "rejected" ? list.reason : running.status === "rejected" ? running.reason : null);
    if (shell().can.imports) {
      void listForeign()
        .then((rows) => {
          const open = rows.filter((row) => row.room === null);
          setForeign(open);
          remember("foreign", open.slice(0, 50));
        })
        .catch(() => undefined);
    }
    setListed(true);
  }, []);
  // The engine was set up while the page was open: its lists come now, not with the next round.
  useEffect(() => {
    if (!browser || engineMissing) return;
    setUnlisted(null);
    void refresh();
  }, [engineMissing]);
  const told = unlisted !== null && !hasOwnScreen(unlisted, setup.engine, browser);
  useEffect(() => {
    if (unlisted === null) resolve("engine");
    else if (told) report(reason(unlisted), { key: "engine", sticky: true });
  }, [unlisted, told]);

  useEffect(() => {
    void shell().whoami().then(setMe);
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

  // The agent another agent's session continues on when it is picked up here.
  const currentAgent = setup.catalog?.presets.find((preset) => preset.id === setup.catalog?.current.preset)?.label ?? null;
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
    folders.forEach((folder) => project(canonicalFolder(folder)));
    const running = new Map(hosted.map((entry) => [entry.room, entry]));
    const joinedRooms = new Set(joinedList.map((item) => item.room));
    for (const session of sessions) {
      if (session.workspace === null || joinedRooms.has(session.room)) continue;
      project(listedUnder(session, session.workspace)).threads.push({
        room: session.room,
        ...(session.worktree === undefined ? {} : { worktree: session.worktree }),
        title: !session.title || session.title.startsWith("(no prompt") ? t("New session") : session.title,
        asked: session.asked,
        updatedAt: session.updated_at,
        running: running.has(session.room),
        external: running.get(session.room)?.external,
        starting: starting?.room === session.room,
        people: session.people,
        parent: parents.get(session.room) ?? null,
      });
    }
    for (const entry of hosted) {
      const list = project(listedUnder(entry, entry.folder)).threads;
      if (!list.some((thread) => thread.room === entry.room)) {
        list.unshift({ room: entry.room, title: t("New session"), updatedAt: new Date().toISOString(), running: true, external: entry.external, starting: false, people: 1, parent: branchNotes[entry.room]?.parent ?? null, ...(entry.worktree === undefined ? {} : { worktree: entry.worktree }) });
      }
    }
    // Claude Code's and Codex's sessions in a folder already open here sit under it, after Plural's own.
    for (const item of foreign) {
      const path = item.project.path === undefined ? null : canonicalFolder(item.project.path);
      const found = path === null ? undefined : byFolder.get(path);
      if (found === undefined) continue;
      found.threads.push({ room: item.id, title: item.title, updatedAt: item.updated_at, running: false, starting: starting?.room === item.id, people: 0, parent: null, source: item.source, continuesWith: currentAgent });
    }
    const latest = (item: Project) => item.threads.reduce((max, thread) => (thread.updatedAt > max ? thread.updatedAt : max), "");
    return [...byFolder.values()].sort((a, b) => latest(b).localeCompare(latest(a)));
  }, [folders, sessions, foreign, hosted, starting, joinedList, parents, branchNotes, currentAgent]);

  // A session runs on this computer alone until it is shared (ADR 0038).
  // `quiet` leaves the error to the caller; it is answered either way. `channel` shares a new room there;
  // `place` says who sees it, or which organization a private one belongs to.
  // Answers `false` when the person chose to keep their running sessions and nothing started.
  // One start at a time: a double click on a row, or ⌘N while the question is open, must not start the
  // same session twice or ask a second question over the first.
  const startingNow = useRef<{ folder: string; room: string | null } | null>(null);
  const start = async (folder: string, resume: string | null, quiet = false, channel?: string, place?: Parameters<typeof startRoom>[4]): Promise<string | null | false> => {
    const busy = startingNow.current;
    if (busy !== null) {
      if (busy.room === resume && (resume !== null || busy.folder === folder)) return false;
      const wait = t("Another session is starting. Try again in a moment.");
      if (!quiet) setProblem(wait);
      return wait;
    }
    startingNow.current = { folder, room: resume };
    if (!quiet) {
      setSettings(null);
      setMission(false);
      setProblem(null);
    }
    setStarting({ folder, room: resume });
    let chosen = folder;
    try {
      // The engine runs so many rooms at once. When the places are taken, the person says whether one
      // ends, or keeps them all: someone may be working in it. A room being continued under another
      // setting no longer takes a place.
      // Before the first answer (the lists shown are the last start's), what runs is asked first.
      const now = listed ? hosted : await listHosted();
      const entry = await startMakingRoom(now.filter((item) => item.room !== resume), resume, askToEnd, () =>
        withFolder(folder, (at) => {
          chosen = at;
          return startRoom(at, resume, false, channel, place);
        }),
      );
      if (entry === null) return false;
      // A host that could not share says why in its note, which a session with history does not show.
      if (resume !== null && channel !== undefined && entry.note !== null) setProblem(entry.note);
      setHosted(await listHosted());
      setActive(entry.room);
      rememberFolder(chosen);
      setFolders(savedFolders());
      void refresh();
      return null;
    } catch (error) {
      if (!quiet) setProblem(reason(error));
      // A start the person agreed to make room for may have ended a session before it failed.
      setHosted(await listHosted().catch(() => hosted));
      return reason(error);
    } finally {
      startingNow.current = null;
      setStarting(null);
    }
  };

  // A private session for a colleague's item, in a folder the person chose. It never ends another to make room.
  const startForInbox = async (folder: string) => {
    if (roomsToEnd(hosted, null).length > 0) throw new Error(t("This computer hosts as many sessions as it can. End one first."));
    let chosen = folder;
    const entry = await withFolder(folder, (at) => startRoom((chosen = at), null));
    rememberFolder(chosen);
    setFolders(savedFolders());
    setHosted(await listHosted());
    void refresh();
    return { room: entry.room, link: parseLink(entry.hostLink), title: folderName(entry.folder) };
  };

  // A session in which this person's agent reads their clone to write a task (ADR 0057). It is not opened, stays on
  // this computer and goes when the task is written.
  const prepareHost = {
    start: async (folder: string) => {
      if (roomsToEnd(await listHosted(), null).length > 0) throw new Error(t("This computer hosts as many sessions as it can. End one first."));
      let chosen = folder;
      const entry = await withFolder(folder, (at) => startRoom((chosen = at), null, true));
      rememberFolder(chosen);
      setFolders(savedFolders());
      return { room: entry.room, link: parseLink(entry.hostLink) };
    },
    end: async (room: string) => {
      await deleteSession(room);
      setHosted((current) => current.filter((item) => item.room !== room));
      void refresh();
    },
  };

  // Takes a team's task as it was read and starts its session (ADR 0057). The task's own window says how it goes
  // and stays until the session is there: fetching the base can take a while. False when the person kept what runs.
  const takeTask = async (task: TeamTask, folder: string, mode: TaskMode, over = false): Promise<boolean> => {
    if (startingNow.current !== null) throw new Error(t("Another session is starting. Try again in a moment."));
    startingNow.current = { folder, room: null };
    try {
      let chosen = folder;
      const now = listed ? hosted : await listHosted();
      const made = await startMakingRoom(now, null, askToEnd, () => withFolder(folder, (at) => takeTaskIn((chosen = at), task, over)));
      if (made === null) return false;
      let said: string | null = null;
      try {
        const ran = await sendTaskStart(parseLink(made.room.hostLink), me?.name || "host", taskStart(made.task, memberName(made.task.text_by), mode, crypto.randomUUID()), task.files, handoverNote(made.task, memberName));
        if (ran.mode !== mode) said = t("This computer cannot keep commands in a sandbox, so the agent asks before each one.");
        else if (ran.left.length > 0) said = t("The agent did not get these files of the task: {names}.", { names: ran.left.join(", ") });
      } catch (error) {
        // The task is this person's and its session is there: only the first words are missing.
        said = t("The session is ready, but the task's text did not reach it: {reason}. Copy it from the task and send it.", { reason: reason(error) });
      }
      rememberFolder(chosen);
      setFolders(savedFolders());
      setHosted(await listHosted());
      setChatAt(null);
      setActive(made.room.room);
      setProblem(said);
      void refresh();
      return true;
    } catch (error) {
      // Room may have been made for it before it failed.
      setHosted(await listHosted().catch(() => hosted));
      throw error;
    } finally {
      startingNow.current = null;
    }
  };

  // A private session in which this person's agent changes a team's file by the notes on it (ADR 0062). The new version
  // goes out only on their click there. False when the person kept what runs.
  const fixFile = async (file: ChannelFile, channel: string, folder: string, words: string): Promise<boolean> => {
    if (startingNow.current !== null) throw new Error(t("Another session is starting. Try again in a moment."));
    startingNow.current = { folder, room: null };
    try {
      let chosen = folder;
      const entry = await startMakingRoom(listed ? hosted : await listHosted(), null, askToEnd, () => withFolder(folder, (at) => startRoom((chosen = at), null)));
      if (entry === null) return false;
      let said: string | null = null;
      const text = fixPrompt(file, channel, words);
      try {
        await sendOnce(parseLink(entry.hostLink), me?.name || "host", { type: "prompt.submit", text, client_request_id: crypto.randomUUID() });
      } catch (error) {
        said = t("The session is ready, but the agent did not get the file: {reason}. Ask it to read {file}.", { reason: reason(error), file: file.id });
      }
      rememberFolder(chosen);
      setFolders(savedFolders());
      setHosted(await listHosted());
      setChatAt(null);
      setActive(entry.room);
      setProblem(said);
      void refresh();
      return true;
    } catch (error) {
      setHosted(await listHosted().catch(() => hosted));
      throw error;
    } finally {
      startingNow.current = null;
    }
  };

  // A folder the engine named with an id, picked or cloned; the path is for showing and remembering.
  const takePicked = (picked: { folder: string; path: string }): string => {
    rememberFolderId(picked.path, picked.folder);
    rememberFolder(picked.path);
    setFolders(savedFolders());
    return picked.path;
  };
  // A folder the engine could not take is said, and nothing is picked: every caller already stops on null.
  const pickFolder = async (): Promise<string | null> => {
    try {
      const picked = await shell().pickFolder();
      return picked === null ? null : takePicked(picked);
    } catch (error) {
      setProblem(reason(error));
      return null;
    }
  };

  // A private session started with no organization on screen is listed only among one's own.
  const startPrivate = async (folder: string) => {
    chooseOrganization(null);
    await start(folder, null);
  };

  // A folder with a past opens on it: Plural's sessions there and every other agent's, to pick one
  // up. One with none starts a session straight away.
  // The list shows at once while other agents' sessions are looked for, which can take a while in a big
  // folder. A listing that fails says so and starts nothing: the person may have meant to pick one up.
  const [folderPast, setFolderPast] = useState<(FolderPast & { loading: boolean; error: string | null }) | null>(null);
  const folderAsked = useRef(0);
  const openFolder = async () => {
    const folder = await pickFolder();
    if (folder !== null) await openPicked(folder);
  };
  const openPicked = async (folder: string) => {
    const path = canonicalFolder(folder);
    const own = sessions
      .filter((entry) => entry.workspace !== null && entry.prompts > 0 && canonicalFolder(entry.project?.path ?? entry.workspace) === path)
      .map((entry) => ({ room: entry.room, title: entry.title, updatedAt: entry.updated_at }));
    const asked = ++folderAsked.current;
    setFolderPast({ folder, own, foreign: [], loading: true, error: null });
    let others: ForeignSession[];
    try {
      // One already continued in Plural is among its own sessions.
      others = (await listForeignIn(folder)).filter((item) => item.room === null);
    } catch (error) {
      if (folderAsked.current === asked) setFolderPast((past) => past && { ...past, loading: false, error: reason(error) });
      return;
    }
    // Closed, or another folder opened, while it was looking.
    if (folderAsked.current !== asked) return;
    if (own.length === 0 && others.length === 0) {
      setFolderPast(null);
      await startPrivate(folder);
    } else setFolderPast((past) => past && { ...past, foreign: others, loading: false });
  };
  const closeFolderPast = () => {
    folderAsked.current++;
    setFolderPast(null);
  };

  // Organizations (ADR 0021). A linked account always has the rail; when the hub has not given the
  // list the rail says why and asks again on a press. Signed out leaves the app as it was.
  const who = shell().can.hub && setup.account?.linked ? (setup.account.email ?? "signed in") : null;
  const polledOrganizations = useOrganizations(tourPreview ? null : who);
  const organizations = demoPreview ? DEMO_BUSY_ORGANIZATIONS : tourPreview ? DEMO_ORGANIZATIONS : polledOrganizations;
  const [orgId, setOrgId] = useState<string | null>(savedOrganization);
  // What to call this person where they join: the hub takes no nameless member.
  const accountName = useAccountName(invited === null ? null : who);
  // In a room a person goes by the name colleagues know, and by the computer's only without one.
  const roomName = organizations.data?.[0]?.me.name || accountName || me?.name || savedName();
  const joinAs = organizations.data?.[0]?.me.name || accountName || savedName() || setup.account?.email?.split("@")[0] || t("Member");
  const view = organizations.data?.find((item) => item.organization.id === orgId) ?? null;
  const manages = view?.me.role === "owner" || view?.me.role === "admin";
  const polledOrganization = useOrganization(demoPreview ? null : (view?.organization.id ?? null));
  const organization = demoPreview ? demoOrganization(view?.organization.id ?? null) : polledOrganization;
  const pluralOn = usePluralOn(view?.organization.id ?? null);
  const [asking, setAsking] = useState<HubAsk | null>(null);
  // The organization's chat (ADR 0026): which channel or topic is on screen, and the live state.
  const [chatAt, setChatAt] = useState<{ channel: string; topic: string | null; tasks?: true; task?: string; files?: true; file?: string } | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  // The context page, and the channel it was opened from (null: the organization's own).
  const [contextFor, setContextFor] = useState<{ channel: string | null; from?: ChatMessage | null } | null>(null);
  const chat = useOrgChat(view?.organization.id ?? null, organization.refresh);
  // Only what this shell draws: a message in a channel renders the chat itself, not the whole app.
  // A profile kept from before (see the chat's `known`) is this person's only while the same account is signed in.
  const chatMe = useChat(chat, (state) => (state.me?.account_id === view?.me.account_id ? state.me : null));
  const chatProfiles = useChat(chat, (state) => state.profiles);
  const chatConversations = useChat(chat, (state) => state.conversations);
  const contextAt = useChat(chat, (state) => state.contextAt);
  // The inbox spans organizations; the open one's events say at once that something came (ADR 0026).
  const inbox = useInbox(who);
  const inboxAt = useChat(chat, (state) => state.inboxAt);
  // A task may have been offered to this person, or be taken by another.
  const tasksAt = useChat(chat, (state) => state.tasksAt);
  useEffect(() => {
    if (inboxAt || tasksAt) inbox.refresh();
  }, [inboxAt, tasksAt]);
  // The bell at the right of the title bar holds all that waits; an alert opens it on Work.
  const [bellOpen, setBellOpen] = useState(false);
  useOpened("settings", settings !== null);
  useOpened("search", searching);
  useOpened("notifications", bellOpen);
  const [bellTab, setBellTab] = useState<BellTab>("work");
  // The side panel: undefined is closed, null shows only the rules for senders.
  const [inboxItem, setInboxItem] = useState<string | null | undefined>(undefined);
  const openWork = () => {
    setBellTab("work");
    setBellOpen(true);
  };
  useInboxAlerts(inbox.data, openWork, (id) => showTaskNow.current(id));
  useRuleRunner(inbox.data, openWork);
  // The pull requests of the tasks taken on this computer, also of sessions that are not running now.
  const taskRooms = useMemo(() => (browser ? [] : [...new Set([...hosted, ...sessions].filter((entry) => entry.worktree?.task !== undefined).map((entry) => entry.room))]), [browser, hosted, sessions]);
  useTaskFollow(taskRooms, (room) => openOwn(room));
  // Mentions and direct messages are heard like the inbox: a sound, and a system alert that opens the chat.
  const pingNames = useRef({ members: organization.data?.members ?? [], channels: organization.data?.channels ?? [] });
  pingNames.current = { members: organization.data?.members ?? [], channels: organization.data?.channels ?? [] };
  useEffect(() => {
    if (chat === null) return;
    chat.onPing = ({ message, direct }) => {
      if (preferences().notify === "off") return;
      const { members, channels } = pingNames.current;
      const who = members.find((member) => member.account_id === message.author_account_id)?.name ?? chat.snapshot().profiles[message.author_account_id]?.display_name ?? message.author_account_id;
      const where = channels.find((channel) => channel.id === message.channel_id)?.name;
      const title = direct ? who : where ? t("{name} mentioned you in #{channel}", { name: who, channel: where }) : t("{name} mentioned you", { name: who });
      beep();
      notify(title, wordsOf(message.body).slice(0, 200) || "…", () => {
        setSettings(null);
        setMission(false);
        // Another organization may be on screen by the time the alert is clicked.
        chooseOrganization(chat.organization);
        setChatAt({ channel: message.channel_id, topic: message.topic_id ?? null });
      }, true);
    };
    return () => {
      chat.onPing = null;
    };
  }, [chat]);
  const channelIds = organization.data?.channels.map((channel) => channel.id).join(",") ?? "";
  useEffect(() => {
    if (chat === null || channelIds === "") return;
    for (const channel of channelIds.split(",")) void chat.loadTopics(channel).catch(() => undefined);
  }, [chat, channelIds]);
  const [contextFromDirect, setContextFromDirect] = useState<ChatMessage | null>(null);
  const myMember = organization.data?.members.find((member) => member.account_id === view?.me.account_id);
  // Each person as this organization sees them: what they set for it over their profile.
  const shownProfiles = useMemo(
    () => Object.fromEntries(Object.entries(chatProfiles).map(([account, profile]) => [account, asShown(profile, organization.data?.members.find((member) => member.account_id === account))!])),
    [chatProfiles, organization.data?.members],
  );
  const chatDirect = chatAt === null ? undefined : chatConversations.find((conversation) => conversation.id === chatAt.channel);
  const memberName = (account: string) => nameOf(account, organization.data?.members ?? [], shownProfiles);
  // A conversation is shown as a channel of its own: the chat is the same.
  const chatChannel =
    chatAt === null
      ? undefined
      : chatDirect !== undefined
        ? { id: chatDirect.id, organization_id: chatDirect.organization_id, name: conversationName(chatDirect, view?.me.account_id ?? "", memberName), description: null, goal: null, repos: [], created_by: chatDirect.created_by, created_at: chatDirect.created_at, archived_at: null }
        : organization.data?.channels.find((channel) => channel.id === chatAt.channel);
  // A channel that is not in this organization (archived, or left) would load for ever. One just made may not be in
  // the last answer yet, so the hub is asked once more before the chat closes.
  const missing = useRef<typeof chatAt>(null);
  const chatMissing = chat !== null && chat.peopleLoaded && organization.data !== null && chatAt !== null && chatChannel === undefined;
  useEffect(() => {
    if (!chatMissing) return;
    if (missing.current === chatAt) return setChatAt(null);
    missing.current = chatAt;
    organization.refresh();
  }, [chatMissing, chatAt, organization.data]);
  const chooseOrganization = (id: string | null) => {
    setChatAt(null);
    setOrgId(id);
    try {
      if (id === null) localStorage.removeItem(ORG_KEY);
      else localStorage.setItem(ORG_KEY, id);
    } catch {
      // Only remembers the choice.
    }
  };
  // The session on screen stays open across organizations; what belongs to the one left (its settings,
  // mission control) closes.
  const switchOrganization = (id: string | null) => {
    if (id === null || id !== orgId) {
      setSettings(null);
      setMission(false);
      setProblem(null);
    }
    chooseOrganization(id);
  };
  // A task an agent added, from its session: it may be in another organization than the one on screen.
  const showTask = (id: string) => {
    void hub().task(id).then(
      (task) => {
        if (task.organization_id !== orgId) chooseOrganization(task.organization_id);
        setSettings(null);
        setMission(false);
        setProblem(null);
        setChatAt({ channel: task.channel_id, topic: null, tasks: true, task: task.id });
      },
      (error: unknown) => setProblem(taskProblem(error)),
    );
  };
  const showTaskNow = useRef(showTask);
  showTaskNow.current = showTask;
  const openTask = useCallback((id: string) => showTaskNow.current(id), []);
  // A file named in a chat, on a page or by an agent: any of its versions leads to it (ADR 0062).
  const showFile = (id: string) => {
    void hub().file(id).then(
      ({ file }) => {
        if (file.organization_id !== orgId) chooseOrganization(file.organization_id);
        setSettings(null);
        setMission(false);
        setProblem(null);
        setContextFor(null);
        setChatAt({ channel: file.channel_id, topic: null, files: true, file: file.id });
      },
      (error: unknown) => setProblem(fileProblem(error)),
    );
  };
  const showFileNow = useRef(showFile);
  showFileNow.current = showFile;
  const versionsAt = useChat(chat, (state) => state.versionsAt);
  const sharedRooms = organization.data?.rooms;
  const teamFiles = useMemo<TeamFiles | null>(
    () => (who === null ? null : { open: (id) => showFileNow.current(id), at: versionsAt, channelOf: (room) => Object.entries(sharedRooms ?? {}).find(([, rooms]) => rooms.some((item) => item.id === room))?.[0] ?? null, taskOf: (room) => (hosted.find((entry) => entry.room === room) ?? sessions.find((entry) => entry.room === room))?.worktree?.task ?? null }),
    [who, versionsAt, sharedRooms, hosted, sessions],
  );
  // What a session's agent was asked to open outside the session (ADR 0064).
  const showOutside = (place: OutsidePlace, target: string | null, organization: string | null) => {
    if (place === "settings") return setSettings("general");
    if (place === "inbox") return openWork();
    if (target === null) return;
    if (place === "task") return showTask(target);
    if (place === "team_file") return showFile(target);
    if (organization !== null && organization !== orgId) chooseOrganization(organization);
    setProblem(null);
    if (place === "context") return setContextFor({ channel: target });
    setSettings(null);
    setMission(false);
    setChatAt({ channel: target, topic: null, ...(place === "tasks" ? { tasks: true as const } : place === "team_files" ? { files: true as const } : {}) });
  };
  const showOutsideNow = useRef(showOutside);
  showOutsideNow.current = showOutside;
  const openPlace = useCallback((place: OutsidePlace, target: string | null, organization: string | null) => showOutsideNow.current(place, target, organization), []);
  const openedOrg = useRef(false);
  useEffect(() => {
    const first = organizations.data?.[0];
    if (!phone || openedOrg.current || first === undefined) return;
    openedOrg.current = true;
    if (view === null) chooseOrganization(first.organization.id);
  }, [phone, organizations.data]);
  // Someone who came to be with their team lands in its channel: a browser without the engine, an invite just
  // accepted, or signing in from the first window. What they open meanwhile stays.
  const [arriving, setArriving] = useState<{ /** Null: the one on screen, else the first. */ organization: string | null; team?: true } | null>(null);
  const arrived = useRef(false);
  const visitor = optionalEngine && !phone && linked && !setup.loading && engineMissing;
  useEffect(() => {
    if (arrived.current || !visitor) return;
    arrived.current = true;
    if (!settingUp && !joining && invited === null && settings === null && active === null) setArriving({ organization: null });
  }, [visitor]);
  useEffect(() => {
    if (arriving === null || organizations.data === null) return;
    if (organizations.data.length === 0 && arriving.organization === null) {
      setArriving(null);
      if (arriving.team) {
        setSettings(null);
        setAsking({ kind: "add", join: true });
      }
      return;
    }
    if (arriving.organization !== null ? view?.organization.id !== arriving.organization : view === null) {
      // One just joined is not in the list yet; it comes with the next answer.
      if (arriving.organization === null) chooseOrganization(organizations.data[0]!.organization.id);
      return;
    }
    if (organization.data === null) return;
    setArriving(null);
    if (arriving.team) setSettings(null);
    const channel = channelToOpen(view!.organization.id, organization.data.channels);
    // A phone's lists are its first screen.
    if (!phone && channel !== null && chatAt === null && (active === null || arriving.organization !== null)) setChatAt({ channel, topic: null });
  }, [arriving, organizations.data, view, organization.data]);
  const seenChannel = chatAt !== null && chatDirect === undefined && chatChannel !== undefined ? chatChannel.id : null;
  useEffect(() => {
    if (seenChannel !== null && view !== null) rememberChannel(view.organization.id, seenChannel);
  }, [seenChannel]);
  useNavKeys({
    desktop: !browser,
    organizations: [null, ...(organizations.data?.map((item) => item.organization.id) ?? [])],
    selected: view?.organization.id ?? null,
    onOrganization: switchOrganization,
    onReveal: () => {
      if (sidebarHidden) toggleSidebar();
    },
    onRecent: (step) => recentStep(step),
    onRecentDone: (go) => recentDone(go),
  });
  const way = (room: SharedRoom) => wayIn(room, view?.me.account_id ?? "", hosted, sessions);
  const removeRoom = (channel: string, room: string) => void hub().removeRoom(channel, room).then(() => organization.refresh(), (error: unknown) => setProblem(reason(error)));
  const openShared = (channel: string, room: SharedRoom) => {
    const found = way(room);
    if (found.kind === "here" || found.kind === "resume") void open(found.folder, room.id);
    else if (found.kind === "join") {
      addJoined(found.link, view?.me.name || me?.name || savedName(), channel, room.title ?? undefined);
      openJoined(room.id);
    } else {
      // No way in from here (its host is away, or it is private): its channel shows why and offers to ask.
      setSettings(null);
      setMission(false);
      setChatAt({ channel, topic: null });
    }
  };
  const shareRoom = async (channel: string, session: Shareable | null): Promise<boolean> => {
    // Before the folder is chosen and a running session stopped: a host that cannot share would only restart it.
    await requireSharing();
    const folder = session?.folder ?? (await pickFolder());
    if (folder === null) return false;
    setSettings(null);
    setMission(false);
    // A host takes its channel when it starts: a running session is stopped and continued there,
    // never while another start is under way, which would leave it stopped.
    if (startingNow.current !== null) throw new Error(t("Another session is starting. Try again in a moment."));
    const running = hosted.find((entry) => entry.room === session?.room);
    if (running !== undefined) await stopRoom(running);
    const failed = await start(folder, session?.room ?? null, true, channel);
    if (failed === false) return false;
    if (failed !== null) throw new Error(failed);
    organization.refresh();
    return true;
  };

  // Opening a project needs the engine: a guest without one is taken to set it up.
  const chooseFolder = () => {
    if (engineMissing) setUpHere();
    else void openFolder();
  };
  const [cloning, setCloning] = useState(false);
  const chooseClone = () => {
    if (engineMissing) setUpHere();
    else setCloning(true);
  };

  const open = async (folder: string, room: string): Promise<void> => {
    const uncover = () => {
      setSettings(null);
      setMission(false);
      setChatAt(null);
    };
    if (hosted.some((entry) => entry.room === room)) {
      // A transition: the sidebar answers the click at once, the session's layout follows.
      startTransition(() => {
        uncover();
        setActive(room);
      });
      return;
    }
    uncover();
    await start(folder, room);
  };

  // Whether the engine stopped it; one it could not stays listed as running, and the person is told why.
  const endingHere = useRef<string | null>(null);
  const ended = async (entry: Hosted): Promise<boolean> => {
    endingHere.current = entry.room;
    try {
      await stopRoom(entry);
      return true;
    } catch (error) {
      setProblem(reason(error));
      return false;
    } finally {
      endingHere.current = null;
    }
  };

  const stop = async (room: string) => {
    const entry = hosted.find((item) => item.room === room);
    if (entry !== undefined && !(await ended(entry))) return;
    setHosted((current) => current.filter((item) => item.room !== room));
    if (active === room) setActive(null);
    void refresh();
    // The hub's row for a shared room changes too: it shows as offline now, not after the next poll.
    organization.refresh();
  };

  // The sessions a start would end, while the person decides; their answer settles the start.
  const [ending, setEnding] = useState<{ rooms: Hosted[]; answer: (yes: boolean) => void } | null>(null);
  const asked = useRef<((yes: boolean) => void) | null>(null);
  const askToEnd = (rooms: Hosted[]) =>
    new Promise<boolean>((answer) => {
      // A question still open is answered "keep" first, so the start waiting on it settles.
      asked.current?.(false);
      const settle = (yes: boolean) => {
        if (asked.current !== settle) return;
        asked.current = null;
        setEnding(null);
        answer(yes);
      };
      asked.current = settle;
      setEnding({ rooms, answer: settle });
    });
  const [deleting, setDeleting] = useState<{ room: string; title: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const remove = async (room: string) => {
    setDeleteBusy(true);
    try {
      await deleteSession(room);
      setHosted((current) => current.filter((item) => item.room !== room));
      setMounted((current) => current.filter((item) => item !== room));
      if (active === room) setActive(null);
      forgetBranch(room);
      forgetParked(room);
      forgetEdits(room);
      forgetRoom(room);
      setDeleting(null);
      void refresh();
      // The daemon took a shared room off the hub as it deleted it: its row goes now, not after the next poll.
      organization.refresh();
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
    if (active !== null && hosted.some((entry) => entry.room === active)) touch(active);
    if (active === null) return;
    // Opened now and seen until left: what it does while on screen is not news after.
    visit(active);
    return () => seenNow(active);
  }, [active]);
  // One pass, so a session list that lands late (a branch just started) cannot drop the open one.
  useEffect(() => {
    const live = (room: string) => hosted.some((entry) => entry.room === room) || joinedList.some((item) => item.room === room);
    // Not stopped from here, which leaves no session on screen: the engine went down, or it was stopped elsewhere.
    if (active !== null && starting === null && endingHere.current !== active && mounted.includes(active) && !live(active)) setProblem(t("The session on screen was stopped outside this window. Open it to go on."));
    setMounted((current) => {
      const kept = current.filter(live);
      return active !== null && live(active) && !kept.includes(active) ? [...kept, active] : kept.length === current.length ? current : kept;
    });
  }, [active, hosted, joinedList]);
  const titleOf = (room: string) => {
    const raw = sessions.find((entry) => entry.room === room)?.title ?? "";
    return !raw || raw.startsWith("(no prompt") ? t("New session") : raw;
  };

  // In an organization a new session asks who sees it and where; the channel on screen is offered.
  const [creating, setCreating] = useState<{ channel: string | null } | null>(null);
  const newSession = (channel: string | null) => {
    // A browser with no engine here is taken to set one up, as for opening a folder.
    if (engineMissing) return setUpHere();
    setCreating({ channel: channel ?? (chatAt !== null && chatDirect === undefined ? chatAt.channel : null) });
  };
  const createSession = async ({ folder, channel, audience, kept, resume }: NewSession) => {
    if (view === null) return;
    // Before anything is stopped to make room for the new one.
    if (channel !== null) await requireSharing();
    const place = channel === null ? { organization: view.organization.id } : audience === "private" || audience === "hidden" ? { audience } : {};
    setSettings(null);
    setMission(false);
    setProblem(null);
    setChatAt(null);
    const failed = await start(folder, resume, true, channel ?? undefined, place);
    if (failed === false) return;
    if (failed !== null) throw new Error(failed);
    // An older host does not keep it under the organization: it is among one's own sessions.
    if (channel === null && !kept) chooseOrganization(null);
    organization.refresh();
  };
  // The sessions this computer keeps, shared ones too, and whether it runs each now and can stop it: a terminal's it cannot.
  const here = useMemo(
    () => {
      const found = new Map<string, HereSession>(sessions.map((session) => [session.room, { stoppable: session.running === true, asked: session.asked, folder: session.workspace }]));
      for (const entry of hosted) found.set(entry.room, { folder: entry.folder, ...found.get(entry.room), stoppable: !entry.external });
      return found;
    },
    [sessions, hosted],
  );
  const own = useMemo(() => {
    if (view === null) return [];
    const mine = new Set([
      ...sessions.filter((session) => !session.shared && session.organization === view.organization.id).map((session) => session.room),
      ...hosted.filter((entry) => entry.organization === view.organization.id).map((entry) => entry.room),
    ]);
    return projects
      .flatMap((project) => project.threads.filter((thread) => mine.has(thread.room)).map((thread) => ({ ...thread, parent: null, folder: project.folder })))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [view?.organization.id, sessions, hosted, projects]);

  const startNew = () => {
    const folder = projects[0]?.folder;
    if (engineMissing) return setUpHere();
    if (view !== null) newSession(null);
    else if (folder) void startPrivate(folder);
    else void openFolder();
  };
  useEffect(
    () =>
      shell().onMenu((action) => {
        if (action === "new-session") startNew();
        else if (action === "join-session") setJoining(true);
      }),
    [projects, view, chatAt, chatDirect, engineMissing],
  );

  // Mission control, the tray and the quick prompt watch every session this app hosts or joined.
  const cards = useMissionTargets({ hosted, joined: joinedList, sessions, me: me?.name ?? "" });
  useAgentSounds(cards, active);
  const waiting = waitingCount(cards);
  const homes = useHomes();
  // What waits for you in each organization, for its tile in the rail.
  const waitingIn: Record<string, number> = {};
  for (const card of cards) {
    const home = homes[card.room];
    if (home !== undefined && waitsForMe(card)) waitingIn[home] = (waitingIn[home] ?? 0) + 1;
  }
  // Getting back to a room from the keyboard (ADR 0040): what it is called, its state, and how to open it now.
  const visits = useVisits();
  // A room "finished, not seen" is one whose agent stopped working after it was last open here; the
  // sessions this computer is in and the hub's rooms are watched for that moment.
  useEffect(() => {
    const listed = new Map(Object.values(organization.data?.rooms ?? {}).flat().map((item) => [item.id, item]));
    const cardOf = new Map(cards.map((card) => [card.room, card]));
    noteWork([...new Set([...listed.keys(), ...cardOf.keys()])].map((room) => [room, workObserved(listed.get(room), cardOf.get(room))] as const));
  }, [cards, organization.data]);
  const roomTarget = (room: string): (SwitchRoom & { go: () => void }) | null => {
    const listed = organization.data ? (organization.data.channels.flatMap((channel) => (organization.data!.rooms[channel.id] ?? []).map((item) => ({ channel, item }))).find(({ item }) => item.id === room) ?? null) : null;
    const running = hosted.find((entry) => entry.room === room);
    const saved = sessions.find((entry) => entry.room === room);
    const guest = joinedList.find((item) => item.room === room);
    const go =
      running !== undefined ? () => void open(running.folder, room)
      : guest !== undefined ? () => openJoined(room)
      : listed !== null && way(listed.item).kind !== "away" ? () => openShared(listed.channel.id, listed.item)
      : saved?.workspace != null ? () => void open(saved.workspace!, room)
      : null;
    if (go === null) return null;
    const title = listed?.item.title ?? (guest ? joinedTitle(guest) : titleOf(room));
    return { id: room, title: title || t("New session"), hint: listed ? `#${listed.channel.name}` : null, state: roomState(listed?.item, cards.find((card) => card.room === room), visits.seen[room], visits.finished[room]), go };
  };
  // Where a task is worked on: this person's own session for it, or a colleague's that they can enter.
  const ownRoomOf = (task: TeamTask) => lastRoomOf(task.id, [...hosted, ...sessions]);
  const sessionOfTask = (task: TeamTask) => {
    if (task.state !== "taken" && task.state !== "review") return null;
    const own = ownRoomOf(task);
    const room = task.taken_by === view?.me.account_id ? (own ?? task.room_id) : task.room_id;
    const target = room == null ? null : roomTarget(room);
    return target === null ? null : { open: target.go, state: target.state };
  };
  const [switching, setSwitching] = useState<{ rooms: (SwitchRoom & { go: () => void })[]; picked: number } | null>(null);
  const switchingNow = useRef(switching);
  switchingNow.current = switching;
  const recentStep = (step: 1 | -1): boolean => {
    const was = switchingNow.current;
    if (was !== null) {
      const next = { ...was, picked: (was.picked + step + was.rooms.length) % was.rooms.length };
      switchingNow.current = next;
      setSwitching(next);
      return true;
    }
    // A room that cannot be opened now (its organization still loading, its host away) is passed over, not forgotten.
    const rooms = visits.recent.flatMap((room) => {
      const target = roomTarget(room);
      return target ? [target] : [];
    }).slice(0, 9);
    if (rooms.length === 0) return false;
    // The one on screen is first, so the first step lands on the one before it.
    const here = rooms[0]!.id === active;
    const next = { rooms, picked: here ? (step > 0 ? Math.min(1, rooms.length - 1) : rooms.length - 1) : step > 0 ? 0 : rooms.length - 1 };
    switchingNow.current = next;
    setSwitching(next);
    return true;
  };
  const recentDone = (go: boolean) => {
    const was = switchingNow.current;
    switchingNow.current = null;
    setSwitching(null);
    if (go && was !== null) was.rooms[was.picked]?.go();
  };
  const missionToggle = { open: mission, waiting, onToggle: () => (setMissionChannel(null), setMission((shown) => !shown)) };
  const openOwn = (room: string) => void open(hosted.find((entry) => entry.room === room)?.folder ?? "", room);
  const openCard = (card: Card) => {
    if (card.kind === "joined") openJoined(card.room);
    else openOwn(card.room);
  };
  const missionAction = useRef<(action: string, detail?: unknown) => void>(() => undefined);
  missionAction.current = (action, detail) => {
    if (action === "mission") {
      setSettings(null);
      setMissionChannel(null);
      setMission((shown) => !shown);
    } else if (action === "report") {
      openReport();
    } else if (action === "quick-prompt") {
      setQuick(true);
    } else if (action === "tray") {
      const picked = detail as TrayAction;
      if (picked.action === "mission") (setMissionChannel(null), setMission(true));
      else if (picked.action === "quick") setQuick(true);
      else if (picked.action === "open") {
        const card = cards.find((item) => item.room === picked.room);
        if (card) openCard(card);
      } else if (picked.action === "allow" || picked.action === "allow-read" || picked.action === "reject") void respond(picked.room, picked.id, picked.action === "allow" ? "once" : picked.action === "allow-read" ? "read" : "reject").catch((error: unknown) => setProblem(reason(error)));
    }
  };
  useEffect(() => shell().onMenu((action, detail) => missionAction.current(action, detail)), []);

  // A room is listed in one channel, so only a private one is offered (an engine that does not say cannot
  // share it either). A terminal's room cannot be restarted from here, and an empty session is a new
  // one. A browser is told no folder paths, so there only a running session can be named.
  const shareable: Shareable[] =
    asking?.kind !== "share"
      ? []
      : sessions.flatMap((session) => {
          const running = hosted.find((entry) => entry.room === session.room);
          const folder = session.workspace ?? running?.folder;
          if (folder === undefined || session.shared !== false || isJoined(session.room) || running?.external || (running === undefined && session.prompts === 0)) return [];
          return [{ room: session.room, title: titleOf(session.room), folder, running: running !== undefined }];
        });

  const channelOpen = chat !== null && view !== null && channelCovers(chatAt, chatChannel !== undefined, settings !== null, mission);
  const current = hosted.find((entry) => entry.room === active) ?? null;
  // A session asked for that is not running yet (new, or a saved one): its view is on screen at once,
  // whatever was open before.
  const newOne = starting !== null && (starting.room === null || !hosted.some((entry) => entry.room === starting.room)) && !mission && settings === null;
  const showingJoined = !newOne && isJoined(active) && active !== null && mounted.includes(active);

  // A phone shows one screen: the lists, or what was picked from them.
  const screen = phone && (settings !== null || mission || starting !== null || active !== null || (chatAt !== null && chatChannel !== undefined));
  const back = usePhoneBack(
    screen,
    () => {
      setSettings(null);
      setMission(false);
      setChatAt(null);
      setActive(null);
      setProblem(null);
    },
    "bottom",
  );
  usePhoneBack(contextFor !== null, () => setContextFor(null));

  // Back never starts an agent: a session that stopped since is stepped over.
  const reachable = (place: Place) =>
    (place.org === null || organizations.data?.some((item) => item.organization.id === place.org) === true) &&
    (place.kind !== "chat" || place.org !== view?.organization.id || organization.data === null || chat?.peopleLoaded !== true || chatConversations.some((item) => item.id === place.channel) || organization.data.channels.some((item) => item.id === place.channel)) &&
    (place.kind !== "session" || hosted.some((entry) => entry.room === place.room) || isJoined(place.room));
  const trail = useViewHistory(starting === null ? placeOf({ org: orgId, settings, mission, chat: chatAt, session: active }) : null, reachable, (place) => {
    if (place.org !== orgId) chooseOrganization(place.org);
    setProblem(null);
    setSettings(place.kind === "settings" ? place.section : null);
    setMission(place.kind === "mission");
    setChatAt(place.kind === "chat" ? { channel: place.channel, topic: place.topic, ...(place.tasks ? { tasks: true as const } : {}) } : null);
    if (place.kind === "session") setActive(place.room);
    else if (place.kind === "home") setActive(null);
  });
  useShortcutSync();
  useShortcuts({
    sidebar: toggleSidebar,
    back: trail.back,
    forward: trail.forward,
    search: () => {
      setQuick(false);
      setSearching((shown) => !shown);
    },
    // The desktop app has these in its menu, which works while a preview has the keyboard too.
    ...(browser
      ? {
          "quick-prompt": () => setQuick(true),
          "new-session": () => (hosts ? startNew() : false),
          "join-session": () => setJoining(true),
          mission: () => missionAction.current("mission"),
        }
      : null),
  });

  // Without the engine nothing runs, so its step shows until it is there, tour or not.
  // A guest joins rooms without it, and gets back here when they ask to host.
  const engineAsked = !tourPreview && hosts && (optionalEngine ? settingUp : !guest) && needsEngine(browser, setup);
  // A browser signs in, or joins by a link: nothing has to be installed first.
  if (optionalEngine && !guest && !settingUp && !tourPreview) {
    if (setup.loading && setup.account === null) return <DeferredScreen />;
    if (!setup.account?.linked) {
      return (
        <div className="h-full bg-background">
          <Suspense fallback={<DeferredScreen />}>
            <SignInScreen
              account={setup.account}
              onChanged={setup.refresh}
              onJoin={() => {
                setGuest(true);
                setJoining(true);
              }}
            />
          </Suspense>
          <UsageNotice firstRunOver={false} />
        </div>
      );
    }
  }
  // Someone who came to a browser for their team is not asked about an agent, only who set the engine up there.
  const firstTime = !hosts || (optionalEngine ? !settingUp && (engineMissing || firstVisit === "new") : guest) ? "seen" : firstVisit;
  const opening = firstWindow({
    visit: firstTime,
    needsEngine: engineAsked,
    waiting: setup.loading,
    busy: invited !== null || joining || settings !== null,
  });
  const lessons = lessonsFor({ hosts, desktop: shell().can.terminal, organizations: organizations.data?.length ?? 0, manages: organizations.data?.some((item) => item.me.role !== "member") ?? false }).filter((item) => item.part === "solo" || shell().can.hub);
  const nextLesson = lesson === null ? null : lessonAfter(lessons, lesson.id, lessonsDone());
  // All of them in a row, from the first not done yet: each ends with a button to the next.
  const startLessons = () => setLesson(firstLesson(lessons, lessonsDone()));
  // Brings the place a lesson's step is about on screen. The step itself says how to get to what is not there yet.
  const showPlace = (place: LessonArea) => {
    setLessonAt({ place });
    setMission(false);
    if (place === "plans") return setSettings("plans");
    setSettings(null);
    setChatAt(null);
    if (place !== "home" && place !== "organization" && active !== null) return;
    if (sidebarHidden) toggleSidebar();
    // A phone shows its lists only with no session over them.
    if (phone) setActive(null);
    // One's own sessions are apart from every organization; an invite needs an organization the person runs.
    if (place === "home" && view !== null) switchOrganization(null);
    const first = organizations.data?.find((item) => item.me.role !== "member") ?? organizations.data?.[0];
    if (place === "organization" && view === null && first !== undefined) switchOrganization(first.organization.id);
  };

  const agent = setup.catalog?.presets.find((preset) => preset.id === setup.catalog?.current.preset) ?? null;
  const rail = showsRail(who !== null, organizations.data);
  // Keep the sidebar at its full inner width while its shell collapses. That avoids
  // reflowing every row during the transition and preserves its state while hidden.
  const sidebarShellWidth = phone ? "100%" : `calc(${sidebarWidth}px${rail ? " + 4.5rem" : ""})`;
  // A phone's lists are its first screen, so they are never hidden there.
  const hidden = sidebarHidden && !phone;
  const ownRunning = hosted.filter((entry) => !entry.external).length;

  return (
    <SetupContext.Provider value={setup}>
    <PhoneBack.Provider value={phone ? back : null}>
    <LessonPlace value={lesson === null ? null : lessonAt}>
    <OrgProfiles value={shownProfiles}>
    {lesson !== null && opening === null ? (
      <Suspense fallback={null}>
        <Guide
          key={lesson.id}
          lesson={lesson}
          number={lessons.findIndex((item) => item.id === lesson.id) + 1}
          count={lessons.length}
          more={nextLesson !== null}
          session={active}
          onPlace={showPlace}
          onEnd={({ done, then }) => {
            if (done) finishLesson(lesson.id);
            if (then === "next") return setLesson(nextLesson);
            setLesson(null);
            // The list again, with this one ticked: after a lesson about the settings the person is in them already.
            if (then === "list" || (done && settings !== null)) setSettings("learning");
          }}
        />
      </Suspense>
    ) : null}
    <div className="relative flex h-full flex-col bg-sidebar">
      <SkipLink />
      <WindowBar
        // The window buttons lie over the page only in the desktop app on a Mac, and not in full screen.
        mac={!browser && me?.platform === "darwin" && !fullScreen}
        icon={view === null ? <LogoMark className="size-3.5" /> : <OrgFace name={view.organization.name} logo={view.organization.logo} />}
        title={view?.organization.name ?? (rail ? t("My sessions") : "Plural")}
        sidebarHidden={hidden}
        onToggleSidebar={toggleSidebar}
        nav={trail}
        onSearch={() => setSearching(true)}
        end={
          <TitleActivity
            cards={cards}
            onOpen={openCard}
            bell={{ open: bellOpen, tab: bellTab, onOpenChange: setBellOpen, onTab: setBellTab, inbox: inbox.data, onInboxChanged: inbox.refresh, onItem: setInboxItem, onTask: openTask, onRoom: openOwn }}
          />
        }
      />
      <div className="flex min-h-0 flex-1">
        <div
          data-sidebar-shell
          aria-hidden={hidden || screen || undefined}
          inert={hidden || screen || undefined}
          className={cn(
            // Clip, not hidden: a hidden overflow still scrolls to what takes the focus, and the organizations slid out of sight.
            "relative shrink-0 overflow-clip transition-[width] duration-200 ease-(--ease-drawer) motion-reduce:transition-none",
            hidden && "pointer-events-none",
          )}
          style={{ width: hidden ? 0 : sidebarShellWidth }}
        >
          <div
            data-app-sidebar
            className={cn(
              "relative flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground transition-[transform,opacity] duration-200 ease-(--ease-drawer) motion-reduce:transition-none",
              hidden && "-translate-x-2 opacity-0",
            )}
            style={{ width: sidebarShellWidth }}
          >
            {/* The room below is the user card's, which lies over both columns. */}
            <div className="flex min-h-0 flex-1 pb-[4.375rem] has-[+[data-update]]:pb-2">
              {rail ? (
                <OrgRail organizations={organizations.data ?? []} selected={view?.organization.id ?? null} onSelect={switchOrganization} onAdd={() => setAsking({ kind: "add", join: false })} waiting={waitingIn} trouble={railTrouble(who !== null, organizations.data, organizations.error)} onRetry={organizations.refresh} />
              ) : null}
              <div className={cn("flex min-h-0 border-border border-t phone:min-w-0 phone:flex-1", rail && "rounded-tl-xl border-border border-s [&>aside]:rounded-tl-xl")}>
                {view !== null ? (
                  <OrgSidebar
                    view={view}
                    organization={organization}
                    // A chat covers the session, so only the chat's row is marked.
                    active={chatAt === null ? active : null}
                    joined={new Set([...joinedList.map((item) => item.room), ...(demoPreview ? demoJoined() : [])])}
                    width={sidebarWidth}
                    onWidth={setSidebarWidth}
                    onOpen={openShared}
                    onOpenCard={openCard}
                    onLeave={leave}
                    onRemoveRoom={removeRoom}
                    wayIn={way}
                    onNewChannel={() => setAsking({ kind: "channel", organization: view.organization.id })}
                    onInvite={() => setAsking({ kind: "invite", organization: view.organization.id })}
                    own={own}
                    here={here}
                    onNewSession={newSession}
                    onOpenOwn={(folder, room) => void open(folder, room)}
                    onStop={(room) => void stop(room)}
                    onDelete={askDelete}
                    onShare={(channel) => engineMissing ? setUpHere() : setAsking({ kind: "share", channel, organizationName: view.organization.name })}
                    onAsk={setAsking}
                    onJoinLink={() => setJoining(true)}
                    mission={missionToggle}
                    chatAt={chatAt}
                    chat={chat}
                    conversations={chatConversations}
                    onDirect={(conversation) => {
                      setSettings(null);
                      setMission(false);
                      setChatAt({ channel: conversation, topic: null });
                    }}
                    onStarted={(conversation) => {
                      chat?.started(conversation);
                      setChatAt({ channel: conversation.id, topic: null });
                    }}
                    onChannel={(channel) => {
                      setSettings(null);
                      setMission(false);
                      setChatAt({ channel, topic: null });
                    }}
                    onTopic={(channel, topic) => {
                      setSettings(null);
                      setMission(false);
                      setChatAt({ channel, topic });
                    }}
                    onContext={(channel) => setContextFor({ channel })}
                  />
                ) : (
                <AppSidebar
                  width={sidebarWidth}
                  onWidth={setSidebarWidth}
                  projects={projects}
                  loading={!listed && sessions.length === 0}
                  pending={starting !== null && starting.room === null ? starting.folder : null}
                  active={active}
                  mission={missionToggle}
                  // Rooms opened from a channel are listed there, while the channels can be shown.
                  joined={joinedList.filter((item) => organizations.data === null || item.channel === undefined).map((item) => ({ room: item.room, host: item.host, title: joinedTitle(item), seenAt: item.seenAt }))}
                  onJoin={() => setJoining(true)}
                  onOpenJoined={openJoined}
                  onLeave={leave}
                  onOpenFolder={chooseFolder}
                  onClone={chooseClone}
                  onNewSession={(folder, worktree) => void start(folder, null, false, undefined, worktree ? { worktree: true } : undefined)}
                  onOpen={open}
                  onStop={(room) => void stop(room)}
                  onDelete={(room) => askDelete(room)}
                />
                )}
              </div>
            </div>
            {hidden ? null : <UpdateNotice running={ownRunning} />}
            {view !== null && chatMe !== null ? (
              // In an organization, you as its people see you: your status, your profile, the settings.
              <div className="no-drag absolute inset-x-0 bottom-0 z-30 p-2">
                <UserPanel
                  me={chatMe}
                  nickname={view.me.name}
                  onPresence={(presence) => void chat?.setPresence(presence).catch((error: unknown) => setProblem(reason(error)))}
                  onEditProfile={() => setEditingProfile(true)}
                  onSettings={(section) => setSettings(section ?? "general")}
                />
              </div>
            ) : (
              <SidebarFooter account={setup.account} connecting={setup.connecting} name={me?.name ?? ""} onSettings={(section) => setSettings(section ?? "general")} />
            )}
          </div>
        </div>
        <main id="main" tabIndex={-1} className={cn("outline-none flex min-w-0 flex-1 flex-col overflow-hidden bg-background surface-grain", phone ? cn("phone-screen absolute inset-0 z-40", !screen && "hidden") : cn("relative border-t", !hidden && "border-s"))}>
          {mission ? (
            <Suspense fallback={null}>
            <MissionControl
              mac={me?.platform === "darwin"}
              onClose={() => setMission(false)}
              onOpen={openCard}
              onOpenFolder={chooseFolder}
              onClone={chooseClone}
              onJoin={() => setJoining(true)}
              onQuickPrompt={() => setQuick(true)}
              channel={missionChannel}
              organizations={(organizations.data ?? []).map(({ organization: item }) => ({ id: item.id, name: item.name, logo: item.logo }))}
              current={view?.organization.id ?? null}
              hub={
                view !== null && organization.data !== null
                  ? {
                      me: view.me.account_id,
                      channels: organization.data.channels.map((item) => ({ id: item.id, name: item.name })),
                      rooms: Object.values(organization.data.rooms).flat(),
                      nameOf: memberName,
                      onOpenRoom: (room) => {
                        setMission(false);
                        openShared(room.channel_id, room);
                      },
                    }
                  : undefined
              }
            />
            </Suspense>
          ) : null}
          {settings !== null ? (
            <Suspense fallback={<DeferredScreen />}>
              <Settings
                setup={setup}
                key={plansOf}
                section={settings}
                onSection={setSettings}
                plans={{
                  organizations: organizations.data,
                  initial: plansOf,
                  onChanged: () => {
                    organization.refresh();
                    organizations.refresh();
                  },
                }}
                learning={{
                  organizations: organizations.data ?? [],
                  current: view?.organization.id ?? null,
                  lessons,
                  onStart: setLesson,
                  onAll: startLessons,
                  onAsk: (id, ask) => {
                    switchOrganization(id);
                    setSettings(null);
                    setAsking(ask);
                  },
                  onContext: (id) => {
                    switchOrganization(id);
                    setSettings(null);
                    setContextFor({ channel: null });
                  },
                }}
                onClose={() => {
                  setPlansOf(null);
                  setArriving(null);
                  setSettings(null);
                }}
                onOpenRoom={(link) => {
                  addJoined(link, roomName);
                  openJoined(link.room);
                }}
                onRunSetup={() => {
                  setSettings(null);
                  setUpHere();
                }}
              />
            </Suspense>
          ) : null}
          {mounted.map((room) => {
            const entry = hosted.find((item) => item.room === room);
            const guest = entry === undefined ? joinedList.find((item) => item.room === room) : undefined;
            // Mission control covers the session; hide it so its side panels do not show through.
            const shown = active === room && !mission && !newOne;
            if (guest !== undefined) {
              return (
                <SessionSlot key={room} shown={shown} covered={channelOpen}>
                  <ErrorBoundary>
                    <RoomAccounts value={roomAccounts(Object.values(organization.data?.rooms ?? {}).flat().find((shared) => shared.id === room)?.owner_account_id ?? null)}>
                    <SessionView
                      // Trusting another key of the host starts the session again, with that key, and so does opening another link to it.
                      key={[guest.link.key, guest.link.invite, guest.link.token].join()}
                      onTrustHost={(key) => trustHost(room, key)}
                      source={{ kind: "joined", room, link: connectLink(guest) }}
                      title={joinedTitle(guest)}
                      name={guest.name || me?.name || "guest"}
                      onStop={() => leave(room)}
                      onRestart={async () => undefined}
                      onDelete={() => leave(room)}
                      onLeave={() => leave(room)}
                      onTakenOver={(started) => tookOver(room, started)}
                      {...(browser ? { onSetup: setUpHere } : {})}
                      onHost={(host) => updateJoined(room, { host, seenAt: Date.now() })}
                      onOpenSettings={() => setSettings("ai")}
                      onClosed={(text) => {
                        // The room goes only with its pass. While that is kept, opening the room again asks to be let in.
                        if (savedRooms().some((saved) => saved.room === room)) unmount(room);
                        else leave(room);
                        setProblem(text);
                      }}
                      active={shown}
                    />
                    </RoomAccounts>
                  </ErrorBoundary>
                </SessionSlot>
              );
            }
            if (entry === undefined) return null;
            return (
              <SessionSlot key={room} shown={shown} covered={channelOpen}>
                <ErrorBoundary>
                  <RoomAccounts value={roomAccounts(view?.me.account_id ?? null)}>
                  <OpenPlace value={openPlace}>
                  <OpenTask value={openTask}>
                  <TeamFilesContext value={teamFiles}>
                  <SessionView
                    source={{ kind: "hosted", hosted: entry }}
                    onReach={(now) => setHosted((current) => current.map((item) => (item.room === now.room ? now : item)))}
                    inChannel={sessions.find((item) => item.room === room)?.shared === true}
                    onHandedOver={() => handedOver(entry)}
                    title={titleOf(room)}
                    asked={sessions.find((item) => item.room === room)?.asked}
                    // `||`: a browser page has no OS user name, and a hello needs one.
                    name={me?.name || "host"}
                    onStop={() => void stop(room)}
                    onRestart={async () => {
                      if (await ended(entry)) await start(entry.folder, room);
                    }}
                    onDelete={() => askDelete(room)}
                    onOpenSettings={() => setSettings("ai")}
                    onClosed={(text) => {
                      setProblem(text);
                      if (active === room) setActive(null);
                    }}
                    family={familyOf(room, lineage, branchNotes)}
                    onOpenSession={(other) => open(sessions.find((item) => item.room === other)?.workspace ?? entry.folder, other)}
                    onBranched={async (made) => {
                      // Kept the others running: the branch is saved and waits in the list.
                      const failed = await start(entry.folder, made, true);
                      return failed === false ? null : failed;
                    }}
                    versions={versions}
                    active={shown}
                  />
                  </TeamFilesContext>
                  </OpenTask>
                  </OpenPlace>
                  </RoomAccounts>
                </ErrorBoundary>
              </SessionSlot>
            );
          })}
          {showingJoined || (!newOne && current !== null && mounted.includes(current.room)) ? null : starting !== null && (current === null || newOne) ? (
            <StartingView room={starting.room} folderName={folderName(starting.folder)} note={null} />
          ) : phone ? null : chatAt !== null && settings === null && !mission ? (
            // A channel is chosen: while its chat is on its way the place stays the channel's, quietly
            // loading. The start screen never shows through between two channels.
            <div className="flex min-h-0 flex-1 flex-col bg-background">
              <ListSkeleton rows={6} avatar className="px-3 pt-16" />
            </div>
          ) : (
            <Welcome
              agent={agent === null ? null : { id: agent.id, label: agent.label, ready: agent.readiness.state === "ready" }}
              asking={setup.catalog === null && setup.connecting}
              connecting={setup.connecting}
              account={setup.account}
              recent={sessions
                .filter((entry) => entry.workspace !== null && entry.prompts > 0)
                .slice(0, 15)
                .map((entry) => ({ room: entry.room, folder: entry.workspace!, title: entry.title, updatedAt: entry.updated_at }))}
              engineMissing={engineMissing}
              foreign={engineMissing ? [] : foreign}
              onForeign={(item) => {
                if (item.project.path !== undefined) void start(item.project.path, item.id);
              }}
              rooms={savedRooms().filter((saved) => !joinedList.some((item) => item.room === saved.room) && !sessions.some((item) => item.room === saved.room))}
              onReopen={(saved) => {
                addJoined(linkOf(saved), saved.name);
                openJoined(saved.room);
              }}
              onOpenFolder={chooseFolder}
              onClone={chooseClone}
              onSetup={setUpHere}
              onSignIn={optionalEngine && setup.account?.linked === false ? () => void shell().login() : null}
              onJoin={() => setJoining(true)}
              onOpen={open}
              onSettings={(section) => setSettings(section)}
            />
          )}
          {channelOpen && chat !== null && view !== null && chatAt !== null && chatChannel !== undefined ? (
            <div className="absolute inset-0 z-20 flex flex-col bg-background">
              <ErrorBoundary>
                <TeamFilesContext value={chatDirect === undefined ? teamFiles : null}>
                <ChannelChat
                  chat={chat}
                  channel={chatChannel}
                  topic={chatAt.topic}
                  onTopic={(topic) => setChatAt({ channel: chatAt.channel, topic })}
                  onContext={(from) => (chatDirect !== undefined ? from !== null && setContextFromDirect(from) : setContextFor({ channel: chatAt.channel, from }))}
                  onInvite={manages ? () => setAsking({ kind: "invite", organization: view.organization.id }) : undefined}
                  onShare={() => engineMissing ? setUpHere() : setAsking({ kind: "share", channel: chatAt.channel, organizationName: view.organization.name })}
                  direct={chatDirect === undefined ? undefined : { group: chatDirect.members.length > 2, face: (size) => <ConversationFace conversation={chatDirect} me={view.me.account_id} nameOf={memberName} size={size} /> }}
                  people={{
                    me: view.me.account_id,
                    members: (organization.data?.members ?? []).filter((member) => chatDirect === undefined || chatDirect.members.includes(member.account_id)),
                    profiles: shownProfiles,
                    manages,
                    onEditProfile: () => setEditingProfile(true),
                    plural: pluralOn,
                  }}
                  rooms={
                    chatDirect === undefined
                      ? {
                          rooms: organization.data?.rooms[chatAt.channel] ?? [],
                          active,
                          onNew: () => newSession(chatAt.channel),
                          onAll: () => {
                            setSettings(null);
                            setMissionChannel(chatAt.channel);
                            setMission(true);
                          },
                        }
                      : undefined
                  }
                  tasks={
                    chatDirect === undefined
                      ? {
                          shown: chatAt.tasks === true,
                          onShow: (shown) => setChatAt({ channel: chatAt.channel, topic: null, ...(shown ? { tasks: true as const } : {}) }),
                          // Its session reaches a remote with this person's own sign-in: only the app on their computer starts one.
                          take: shell().kind === "desktop" && !engineMissing ? takeTask : null,
                          prepare: shell().kind === "desktop" && !engineMissing ? prepareHost : null,
                          read: shell().kind === "desktop" && !engineMissing ? (task, folder) => readTaskIn(folder, task) : null,
                          folders: folders.slice(0, 12),
                          pickFolder,
                          sessionOf: sessionOfTask,
                          workOf: ownRoomOf,
                          onProject: organization.refresh,
                          open: chatAt.task,
                          onOpened: () => setChatAt((at) => (at === null ? null : { channel: at.channel, topic: at.topic, ...(at.tasks ? { tasks: true as const } : {}) })),
                        }
                      : undefined
                  }
                  files={
                    chatDirect === undefined
                      ? {
                          shown: chatAt.files === true,
                          onShow: (shown) => setChatAt({ channel: chatAt.channel, topic: null, ...(shown ? { files: true as const } : {}) }),
                          open: chatAt.file ?? null,
                          onOpen: (file) => setChatAt({ channel: chatAt.channel, topic: null, files: true, ...(file === null ? {} : { file }) }),
                          onTell: (file) => chat.send(chatAt.channel, null, { body: fileLink(file.id, file.file.name) }),
                          fix: shell().kind === "desktop" && !engineMissing ? { folders: folders.slice(0, 12), pickFolder, start: fixFile } : null,
                        }
                      : undefined
                  }
                />
                </TeamFilesContext>
              </ErrorBoundary>
            </div>
          ) : null}
        </main>
      </div>
      {inboxItem !== undefined && inbox.data !== null ? (
        <Suspense fallback={null}>
          <InboxPanel
            inbox={inbox.data}
            id={inboxItem}
            sessions={cards.filter((card) => card.isHost && card.status !== "offline" && card.status !== "connecting")}
            fresh={{
              folders: folders.slice(0, 8),
              start: startForInbox,
              pick: pickFolder,
              open: (room) => {
                setInboxItem(undefined);
                setMission(false);
                setActive(room);
              },
            }}
            onChanged={inbox.refresh}
            onClose={() => setInboxItem(undefined)}
          />
        </Suspense>
      ) : null}
      {contextFromDirect !== null ? (
        <ContextTarget
          channels={organization.data?.channels ?? []}
          onPick={(channel) => {
            setContextFor({ channel, from: contextFromDirect });
            setContextFromDirect(null);
          }}
          onClose={() => setContextFromDirect(null)}
        />
      ) : null}
      {contextFor !== null && view !== null ? (
        <Suspense fallback={null}>
        <TeamFilesContext value={teamFiles}>
        <ContextPanel
          organization={{ id: view.organization.id, name: view.organization.name }}
          channel={contextFor.channel === null ? null : (organization.data?.channels.find((item) => item.id === contextFor.channel) ?? null)}
          version={contextAt}
          from={contextFor.from ?? null}
          me={view.me.account_id}
          manages={manages}
          nameOf={(account) => nameOf(account, organization.data?.members ?? [], shownProfiles)}
          onClose={() => setContextFor(null)}
        />
        </TeamFilesContext>
        </Suspense>
      ) : null}
      {editingProfile && chat !== null && chatMe !== null ? (
        <Suspense fallback={null}>
        <ProfileStudio
          me={chatMe}
          member={myMember}
          organization={view?.organization.name ?? null}
          onClose={() => setEditingProfile(false)}
          onSave={async (profile, org) => {
            if (Object.keys(profile).length > 0) await chat.updateProfile(profile);
            if (Object.keys(org).length > 0) await chat.updateOrgProfile(org);
          }}
        />
        </Suspense>
      ) : null}
      {asking !== null ? (
        <Suspense fallback={null}>
      <HubDialogs
        ask={asking}
        name={me?.name || savedName()}
        view={view}
        members={organization.data?.members ?? []}
        channels={organization.data?.channels.map((channel) => channel.name) ?? []}
        sessions={shareable}
        onAsk={setAsking}
        onOrganization={(id) => {
          switchOrganization(id);
          organizations.refresh();
        }}
        onChanged={() => {
          organization.refresh();
          organizations.refresh();
        }}
        onLeft={() => {
          // A room of the organization left is no longer one's to stay in.
          setActive(null);
          switchOrganization(null);
          organizations.refresh();
        }}
        onShare={shareRoom}
        onPages={() => setContextFor({ channel: null })}
        onPlan={() => {
          setPlansOf(view?.organization.id ?? null);
          setSettings("plans");
        }}
      />
        </Suspense>
      ) : null}
      {/* It waits for the first window to be over: only then is the first run done. */}
      {opening === null && firstTime === "seen" ? <UsageNotice firstRunOver /> : null}
      {opening === "engine" || opening === "agent" ? (
        <Suspense fallback={null}>
          <FirstRun
            setup={setup}
            engine={opening === "engine"}
            onProject={() => {
              firstRunOver();
              void openFolder();
            }}
            onProjects={(projects) => {
              firstRunOver();
              // Oldest first, so the project worked in last ends up on top. `listForeign` learnt their ids.
              for (const folder of [...projects].reverse()) rememberFolder(folder);
              setFolders(savedFolders());
            }}
            onAgents={() => setSettings("ai")}
            onLessons={() => {
              firstRunOver();
              startLessons();
            }}
            onLater={firstRunOver}
            onTeam={
              setup.account?.linked === false
                ? () => {
                    firstRunOver();
                    setArriving({ organization: null, team: true });
                    setSettings("account");
                  }
                : undefined
            }
            onNoEngine={optionalEngine ? () => setSettingUp(false) : undefined}
            onJoin={
              browser
                ? () => {
                    setGuest(true);
                    setJoining(true);
                  }
                : undefined
            }
          />
        </Suspense>
      ) : null}
      {opening === "news" ? (
        <Suspense fallback={null}>
          <WhatsNew
            onTry={() => {
              firstRunOver();
              startLessons();
            }}
            onClose={firstRunOver}
          />
        </Suspense>
      ) : null}
      {hidden ? <UpdateNotice floating running={ownRunning} /> : null}
      {folderPast !== null ? (
        <FolderSessions
          past={folderPast}
          loading={folderPast.loading}
          error={folderPast.error === null ? null : t(folderPast.error)}
          agent={agent?.label ?? null}
          onClose={closeFolderPast}
          onNew={() => {
            closeFolderPast();
            void startPrivate(folderPast.folder);
          }}
          onOpen={(id) => {
            closeFolderPast();
            if (isForeign(id)) {
              chooseOrganization(null);
              void start(folderPast.folder, id);
            } else void open(folderPast.folder, id);
          }}
        />
      ) : null}
      {creating !== null && view !== null ? (
        <NewSessionDialog
          organization={view.organization.id}
          organizationName={view.organization.name}
          channels={organization.data?.channels ?? []}
          channel={creating.channel}
          folders={projects.map((project) => project.folder)}
          mayShare={canShare(view.me)}
          foreign={shell().can.imports ? foreign : null}
          onLoadForeign={listForeignIn}
          onPickFolder={pickFolder}
          onCreate={createSession}
          onJoin={() => {
            setCreating(null);
            setJoining(true);
          }}
          onClose={() => setCreating(null)}
        />
      ) : null}
      <SearchPalette
        open={searching}
        onOpenChange={setSearching}
        projects={projects}
        joined={joinedList.map((item) => ({ room: item.room, host: item.host ?? null, title: joinedTitle(item) }))}
        organizations={organizations.data}
        view={view}
        organized={organization.data}
        wayIn={way}
        active={active}
        nameOf={memberName}
        onSession={(folder, room) => void open(folder, room)}
        onJoined={openJoined}
        onRoom={openShared}
        onChannel={(channel) => {
          if (sidebarHidden) toggleSidebar();
          requestAnimationFrame(() => document.getElementById(`channel-${channel}`)?.focus());
        }}
        onOrganization={(id) => {
          if (sidebarHidden) toggleSidebar();
          switchOrganization(id);
        }}
        commands={[
          ...(hosts && view !== null ? [{ label: t("New session"), run: () => newSession(null) }] : []),
          { label: t("Mission control"), run: () => (setSettings(null), setMissionChannel(null), setMission(true)) },
          { label: t("Quick prompt"), run: () => setQuick(true) },
          { label: t("Report a problem"), run: () => openReport() },
          { label: t("Join with a link"), run: () => setJoining(true) },
          ...(hosts ? [{ label: t("Open a project folder"), run: chooseFolder }, { label: t("Clone from GitHub"), run: chooseClone }] : []),
          { label: t("Settings"), run: () => setSettings("general") },
          { label: t("Learning"), run: () => setSettings("learning") },
          { label: t("Go through all the lessons"), run: startLessons },
          ...projects.map((project) => ({ label: t("New session in {folder}", { folder: folderName(project.folder) }), run: () => void start(project.folder, null) })),
        ]}
      />
      {/* The engine names a page's clone by its name only, as it does a folder picked in its dialog. */}
      <CloneDialog open={cloning} onClose={() => setCloning(false)} onCloned={(cloned) => void openPicked(takePicked({ folder: cloned.folder, path: cloned.path ?? cloned.name }))} />
      {switching !== null ? <RoomSwitcher rooms={switching.rooms} picked={switching.picked} current={active} /> : null}
      {shell().can.browser ? <BrowserLayer rooms={hosted.map((item) => item.room)} /> : null}
      <QuickPrompt open={quick} preferred={active} onClose={() => setQuick(false)} onOpen={openCard} />
      <JoinDialog
        open={joining && opening !== "engine"}
        onOpenChange={(open) => {
          setJoining(open);
          if (!open) clearShared();
        }}
        name={roomName}
        initial={shared}
        joinedRooms={joinedList.map((item) => item.room)}
        onJoin={(read, name) => {
          clearShared();
          setJoining(false);
          setProblem(null);
          const own = hosted.find((entry) => entry.room === read.link.room);
          // The link of a session that runs here: as one joined it would hide the person's own.
          if (own !== undefined) return void open(own.folder, own.room);
          addJoined(read.link, name);
          if (browser) rememberName(name);
          // A room joined by a link is listed among one's own, not in a channel.
          chooseOrganization(null);
          openJoined(read.link.room);
        }}
        onInvite={(code) => {
          clearShared();
          setJoining(false);
          holdInvite(code);
          setInvited(code);
        }}
      />
      {/* It waits for the first run: there is no agent to go on with before that. */}
      {continuing !== "" && opening === null && (browser || firstVisit === "seen") ? (
        <ContinueDialog
          key={continuing}
          id={continuing}
          agent={agent?.label ?? null}
          onContinue={(item) => {
            endContinuing();
            const folder = item.project.path;
            if (folder === undefined) return;
            chooseOrganization(null);
            // One continued here before is opened as the Plural session it became.
            void (item.room === null ? start(folder, item.id) : open(folder, item.room));
          }}
          onClose={endContinuing}
        />
      ) : null}
      {invited !== null && shell().can.hub && settings === null && opening !== "engine" ? (
        <OrgInviteDialog
          code={invited}
          signedIn={setup.account === null && setup.connecting ? null : linked}
          name={joinAs}
          onSignIn={() => (browser ? void shell().login() : setSettings("account"))}
          onOpen={(id) => {
            endInvite();
            // They came for this organization: the lessons can wait in Settings.
            firstRunOver();
            switchOrganization(id);
            setArriving({ organization: id });
            organizations.refresh();
          }}
          onClose={(over) => (over ? endInvite() : setInvited(null))}
        />
      ) : null}
      <Dialog open={ending !== null} onOpenChange={(open) => !open && ending?.answer(false)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("End a session to start this one?")}</DialogTitle>
            <DialogDescription>
              {t("This computer hosts as many sessions as it can. Starting this one ends {sessions} for everyone in it.", {
                sessions: (ending?.rooms ?? []).map((room) => `“${t(titleOf(room.room))}”`).join(", "),
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => ending?.answer(false)}>
              {t("Keep it running")}
            </Button>
            <Button variant="destructive" onClick={() => ending?.answer(true)}>
              {t("End it and start")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && !deleteBusy && setDeleting(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Delete this session for everyone?")}</DialogTitle>
            <DialogDescription>
              {t("“{title}” ends for everyone in it, and its history is removed from this computer. This cannot be undone.", { title: t(deleting?.title ?? "") })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={deleteBusy} onClick={() => setDeleting(null)}>
              {t("Keep it")}
            </Button>
            <Button variant="destructive" disabled={deleteBusy} onClick={() => deleting && void remove(deleting.room)}>
              {deleteBusy ? <Spinner size="sm" /> : <Trash2Icon />} {t("Delete for everyone")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
    </OrgProfiles>
    </LessonPlace>
    </PhoneBack.Provider>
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
  asking,
  connecting,
  account,
  recent,
  foreign,
  onForeign,
  engineMissing,
  rooms,
  onReopen,
  onOpenFolder,
  onClone,
  onSetup,
  onSignIn,
  onJoin,
  onOpen,
  onSettings,
}: {
  agent: { id: string; label: string; ready: boolean } | null;
  /** Which AI this computer runs is not known yet, and is being asked. */
  asking: boolean;
  connecting: boolean;
  account: { linked: boolean; email: string | null } | null;
  recent: Recent[];
  /** Other agents' sessions on this computer, to continue in Plural. */
  foreign: ForeignSession[];
  onForeign: (item: ForeignSession) => void;
  /** A browser with no Plural on this computer: it can join rooms, not host them. */
  engineMissing: boolean;
  /** Rooms this browser was in and has not joined again. */
  rooms: SavedRoom[];
  onReopen: (room: SavedRoom) => void;
  onOpenFolder: () => void;
  onClone: () => void;
  onSetup: () => void;
  /** In a browser that is not signed in, where someone with a link alone is let in; else null. */
  onSignIn: (() => void) | null;
  onJoin: () => void;
  onOpen: (folder: string, room: string) => void;
  onSettings: (section: "ai" | "connectors" | "account") => void;
}) {
  const keys = useShortcutKeys();
  const { wallpaper } = useAppearance();
  return (
    <div className="@container relative h-full min-h-0 overflow-y-auto">
      {wallpaper === "none" ? <div className="pixel-grid" /> : <Backdrop />}
      <div className="drag-region absolute inset-x-0 top-0 h-(--workspace-topbar-height)" />
      <div className="relative flex min-h-full">
      <div className="relative m-auto grid w-full max-w-5xl grid-cols-1 items-start gap-8 px-7 py-10 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] @4xl:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)] @2xl:gap-10">
        <section className="flex min-w-0 flex-col gap-6">
          <LogoMark className="size-11 text-foreground" />
          <div className="space-y-3.5">
            <h1 className="text-4xl leading-[1.04] font-bold tracking-tight text-foreground @4xl:text-5xl">
              {t("What are we")}
              <br />
              <span className="text-foreground/55">{t("building today?")}</span>
            </h1>
            <p className="max-w-[46ch] text-base leading-relaxed text-pretty text-foreground/80">
              {engineMissing ? t("Join a session with the link a teammate sent. To host one, set Plural up on this computer.") : t("Open a project to start a session with your agent, or join a teammate's with the link they sent.")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {engineMissing ? (
              <>
                <Button size="lg" className="gel-button no-drag h-11 rounded-xl px-5 text-[15px]" onClick={onJoin}>
                  <LinkIcon /> {t("Join with a link")}
                </Button>
                {onSignIn !== null ? (
                  <Button size="lg" variant="outline" className="no-drag h-11 rounded-xl px-4 text-[15px]" onClick={onSignIn}>
                    <UsersIcon /> {t("Sign in to your team")}
                  </Button>
                ) : null}
                <Button size="lg" variant="outline" className="no-drag h-11 rounded-xl px-4 text-[15px]" onClick={onSetup}>
                  {t("Set up Plural on this computer")}
                </Button>
              </>
            ) : (
              <>
                <Button size="lg" className="gel-button no-drag h-11 rounded-xl px-5 text-[15px]" onClick={onOpenFolder}>
                  <FolderPlusIcon /> {t("Open a project folder")}
                </Button>
                <Button size="lg" variant="outline" className="no-drag h-11 rounded-xl px-4 text-[15px]" onClick={onClone}>
                  <GithubMark /> {t("Clone from GitHub")}
                </Button>
                <Button size="lg" variant="outline" className="no-drag h-11 rounded-xl px-4 text-[15px]" onClick={onJoin}>
                  <LinkIcon /> {t("Join with a link")}
                </Button>
              </>
            )}
          </div>
          <ContinueList
            items={[
              ...recent.map((item) => ({
                key: `own:${item.room}`,
                icon: <Avatar name={item.room} className="size-7" />,
                title: item.title,
                note: folderName(item.folder),
                at: item.updatedAt,
                open: () => onOpen(item.folder, item.room),
              })),
              ...foreign.map((item) => ({
                key: `agent:${item.id}`,
                icon: <ProviderLogo id={foreignAgent(item.source).logo} label={foreignAgent(item.source).name} size={28} />,
                title: item.title,
                // Who carries it on here is the agent chosen now, not the one it came from.
                note: agent === null ? `${foreignAgent(item.source).name} · ${item.folder}` : `${foreignAgent(item.source).name} · ${t("continues with {agent}", { agent: agent.label })} · ${item.folder}`,
                at: item.updated_at,
                open: () => onForeign(item),
              })),
              // A session of one's own that was also joined by link is listed once, as one's own.
              ...rooms.filter((saved) => !recent.some((item) => item.room === saved.room)).map((saved) => ({
                key: `joined:${saved.room}`,
                icon: <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground/8 text-foreground/70"><LinkIcon className="size-3.5" /></span>,
                title: t("A teammate's session"),
                note: t("as {name} on {where}", { name: saved.name, where: hostOf(saved.url) }),
                at: new Date(saved.savedAt).toISOString(),
                open: () => onReopen(saved),
              })),
            ].sort((x, y) => y.at.localeCompare(x.at))}
          />
        </section>
        {engineMissing ? null : (
        <aside className="flex min-w-0 flex-col gap-2 @3xl:pt-[4.25rem]">
          <p className="px-1 text-xs font-medium text-foreground/70">{t("This computer")}</p>
          <div className="aero-glass flex flex-col divide-y divide-foreground/8 overflow-hidden rounded-2xl">
            <StatusRow
              icon={agent ? <ProviderLogo id={agent.id} label={agent.label} size={28} /> : <BotIcon className="size-5" />}
              title={agent ? agent.label : asking ? "Connecting…" : "Pick an AI"}
              note={agent ? (agent.ready ? "Runs new sessions" : "Needs setting up") : "Claude Code, Codex, API keys…"}
              tone={agent?.ready ? "ok" : agent === null && asking ? "off" : "warn"}
              onClick={() => onSettings("ai")}
            />
            <StatusRow
              icon={<MyAvatar seed={account?.email ?? "you"} className="size-7" />}
              title={account === null ? unknownYet(connecting) : account.linked ? (account.email ?? "Signed in") : "Not signed in"}
              note={account === null || account.linked ? "Plural account" : "Sign in to share through the relay"}
              tone={account === null ? "off" : account.linked ? "ok" : "warn"}
              onClick={() => onSettings("account")}
            />
          </div>
          <p className="mt-3 px-1 text-xs font-medium text-foreground/70">{t("Keys")}</p>
          <dl className="aero-glass flex flex-col divide-y divide-foreground/8 overflow-hidden rounded-2xl text-sm">
            {KEYS.filter((action) => keys(action)).map((action) => (
              <div key={action} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <dt className="min-w-0 truncate text-foreground/85">{t(SHORTCUTS[action].label)}</dt>
                <dd className="shrink-0">
                    <kbd className="flex h-6 min-w-6 items-center justify-center rounded-md bg-foreground/8 px-1.5 font-sans text-xs text-foreground/75 ring-1 ring-foreground/10 ring-inset">{keys(action)}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </aside>
        )}
      </div>
      </div>
    </div>
  );
}


interface ContinueItem {
  key: string;
  icon: React.ReactNode;
  title: string;
  note: string;
  at: string;
  open: () => void;
}

/**
 * Everything one can pick up again, newest first, in one list: Plural's own sessions, Claude Code's and
 * Codex's (a click brings one in with its history), and teammates' sessions this app was in.
 */
/** The keys worth learning first, shown on the start screen. */
const KEYS = ["new-session", "join-session", "search", "mission"] as const;

function ContinueList({ items }: { items: ContinueItem[] }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = items.slice(0, all ? 50 : 5);
  return (
    // On glass, so the rows read on any wallpaper and the list has an edge of its own.
    <div className="aero-glass flex min-w-0 flex-col overflow-hidden rounded-2xl">
      <p className="px-3.5 pt-3 pb-1.5 text-xs font-medium text-foreground/70">{t("Continue where you left off")}</p>
      {/* Opened, the list scrolls in a room of its own: the page around it does not move. */}
      <div className={cn("flex min-w-0 flex-col px-1.5", all && "max-h-[19rem] overflow-y-auto overscroll-contain")}>
        {shown.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={item.open}
            className="no-drag group relative flex min-h-14 min-w-0 shrink-0 items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 outline-none hover:bg-foreground/7 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.icon}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium">{item.title}</span>
              <span className="block truncate text-xs text-foreground/65">{item.note}</span>
            </span>
            <span className="shrink-0 text-xs text-foreground/55 tabular-nums transition-opacity duration-150 group-hover:opacity-0">{agoPhrase(item.at)}</span>
            <ArrowRightIcon className="absolute end-4 size-4 shrink-0 text-foreground/70 opacity-0 transition duration-150 group-hover:translate-x-0.5 group-hover:opacity-100" />
          </button>
        ))}
      </div>
      {items.length > 5 ? (
        <button type="button" onClick={() => setAll(!all)} className="no-drag mt-1 border-t border-foreground/8 px-3.5 py-2 text-left text-xs text-foreground/70 transition-colors duration-150 hover:bg-foreground/5 hover:text-foreground">
          {all ? t("Show fewer") : t("Show {count} more", { count: Math.min(items.length, 50) - 5 })}
        </button>
      ) : (
        <span className="h-1.5" />
      )}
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
