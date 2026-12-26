// One session on screen: T3 Code's chat layout (https://github.com/pingdotgg/t3code, MIT License)
// over a Plural room: one this app hosts, or one someone else hosts that this person joined.
import { lang, t } from "~/i18n";
import { answerAsk, isLocal, openWebTab, pickWebTab, tabsOf, useBrowserTabs } from "~/session/browser";
import { beginEdit, editOf, endEdit, unsavedFiles } from "~/state/fileEdits";
import { notify, usePreferences } from "~/state/preferences";
import {
  DaemonError,
  activity as activityOf,
  AGENT_MENTION,
  contextMeter,
  inMentionMode,
  isApprover,
  label,
  mentionable,
  parseLink,
  parsePreviewInput,
  tasksFor,
  questionsFor,
  PERMISSION_LABELS,
  permissionModes,
  routeOf,
  type Command,
  type JoinLink,
  type Participant,
  type ProposalView,
  type StartedRoom,
  lastReply,
} from "@plural/client";
import { Settings2Icon, DoorOpenIcon, HandHelpingIcon, GitForkIcon, PanelRightIcon, RotateCcwIcon, Trash2Icon, WifiOffIcon, CheckIcon, ChevronDownIcon, CopyIcon, EllipsisIcon, FolderIcon, LinkIcon, LockOpenIcon, PowerIcon, ShieldIcon, UsersIcon } from "lucide-react";
import { lazy, Suspense, use, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { deviceFingerprint } from "~/shell/computers";
import { pluginHints, skillHints } from "~/lib/commands";
import { atStart } from "~/lib/startOfRoom";
import { shareLink } from "~/lib/joinLink";
import { LessonPlace } from "~/lib/lessons";
import { track } from "~/lib/analytics";
import { cn, sentenceCase } from "~/lib/utils";
import { useShortcutKeys, useShortcuts } from "~/state/shortcuts";
import { usePhone, usePhoneBack } from "~/lib/device";
import { daemon, reason, shell, folderName, type Hosted } from "~/platform";
import { TakeOverDialog } from "./TakeOverDialog";
import { BackButton } from "./PhoneBack";
import { rememberFolderId, setReach, startRoom, stopRoom, wasOpened, withFolder } from "~/state/rooms";
import { useTerminals } from "~/session/terminals";
import { useChanges } from "~/session/useChanges";
import { openedBy, useSession } from "~/session/useSession";
import { FeedSkeleton, useLoadingVisible } from "./ui/skeleton";
import { runTask, setLending, taskPrompt, useLending } from "~/session/lend";
import { answersItself, questionPrompt } from "~/session/questions";
import { useSetupContext } from "~/state/context";
import { TaskBanner, type TaskRun } from "./chat/AgentAsks";
import { onScreen } from "~/lib/onScreen";
import { useKeepShown } from "~/session/shownRequest";
import { useRequestKeys } from "~/session/useRequestKeys";
import { useSubmit } from "~/session/useSubmit";
import { againPrompt } from "~/lib/files";
import { useFileList } from "~/state/files";
import { NewerFileBanners, useFilesChannel, useNewerFiles } from "./hub/files/SessionFiles";
import { TeamFilesContext } from "./hub/files/parts";
import { useAttachments } from "~/session/useAttachments";
import { readBudget } from "~/lib/pricing";
import { DropZone } from "./chat/DropZone";
import { SpendBanners } from "./chat/SpendBanners";
import { UsagePopover } from "./chat/UsagePopover";
import { NewHostDialog, SealBadge } from "./SealBadge";
import { Composer } from "./chat/Composer";
import { WatchingBanner } from "./chat/WatchingBanner";
import { QueuedPrompts, type Queued } from "./chat/QueuedPrompts";
import { ModelPicker } from "./chat/ModelPicker";
import { ChatModeBadge } from "./chat/ChatModeBadge";
import { useDefaultChatMode } from "~/session/useDefaultChatMode";
import { Critter, CrewStrip } from "./details/Crew";
import { DetailsPage } from "./details/DetailsPanel";
import { StepsBar } from "./StepsBar";
import { leftRunning, showsSteps } from "~/lib/steps";
import { filesAfter, promptsBeforeChanges } from "~/lib/restore";
import { RestoreDialog } from "./chat/RestoreDialog";
import type { Restoring } from "./chat/Timeline";
import { DiffPane, ToolPane } from "./canvas/CanvasPane";
import { SessionPanel } from "./SessionPanel";
import type { DiffTarget } from "./canvas/ChangesPane";
import { DiscardDialog } from "./details/ChangesTab";
import { canvasDocs, fileDoc, isWholePath, openedElsewhere, withDocTab, type CanvasDoc } from "~/lib/canvas";
import { closeTool, HIDDEN, hidePanel, isTool, keptPage, openTab, pageOf, reopened, toggleTab, type Panel, type PanelTab, type Tool } from "~/lib/panel";
import { FileChoice, type SeveralFiles } from "./chat/FileChoice";
import { OpenFile, type FileOpener } from "./chat/FileLink";
import { siteFiles } from "~/lib/site";
import { isFresh, isOutside, tabOf } from "~/lib/appPlace";
import { ReviewAsked } from "./details/WorktreeBar";
import { OpenPlace } from "./OpenPlace";
import { Requests, waitingRequests } from "./chat/Requests";
import { QuoteButton } from "./chat/QuoteButton";
import { SelectionLayer, type Selector } from "./chat/SelectionLayer";
import { useTyping } from "~/session/useTyping";
import { useShareSelection } from "~/session/useShareSelection";
import { HandoverBanner } from "./chat/HandoverBanner";
import { Avatar, Timeline, type Branching, type Editing, type MessageExtras } from "./chat/Timeline";
import { Lightbox, type LightboxState } from "./chat/Lightbox";
import { looksLikePicture, type FileRef } from "./chat/MessageFiles";
import type { EditDraft } from "./chat/PromptEditor";
import { anchorOf, versionsOf, type VersionSession } from "~/lib/versions";
import { BranchesMenu } from "./BranchesMenu";
import { ToEnd, useFollowEnd } from "./chat/FollowEnd";
import { oneLine, queueResend, queueScroll, rememberAnchor, rememberBranch, takeResend, takeScroll, type BranchNode } from "~/lib/branches";
import { Backdrop } from "./Backdrop";
import { useStoredWidth } from "./ResizeHandle";
import { useAppearance } from "~/state/appearance";
import { Badge } from "./ui/badge";
import { EditorRoom, OpenInEditor } from "./OpenInEditor";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";
import { NameCardBody } from "./NameTip";
import { Tip } from "./ui/tip";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "./ui/dialog";
import { Menu, MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "./ui/menu";

export type SessionSource = { kind: "hosted"; hosted: Hosted } | { kind: "joined"; room: string; link: JoinLink };

interface SessionViewProps {
  source: SessionSource;
  title: string;
  /** The first prompt in one line, told on hover beside the title. */
  asked?: string | undefined;
  name: string;
  onStop: () => void;
  onRestart: () => Promise<void>;
  onDelete: () => void;
  onOpenSettings: () => void;
  /** The view has nothing more to show: why, or null when the person stopped waiting at the door. */
  onClosed: (reason: string | null) => void;
  /** A hosted session: it was opened to people on other computers or closed to them, and its links are these now. */
  onReach?: (hosted: Hosted) => void;
  /** A hosted session: shown in a hub channel, which needs the relay. */
  inChannel?: boolean;
  /** A hosted session: someone else's computer hosts it now. */
  onHandedOver?: () => void;
  /** A joined session: leave it and forget it on this computer. */
  onLeave?: () => void;
  /** A joined session: the person says that this key is the host's, after a computer with it answered. */
  onTrustHost?: (key: string) => void;
  /** A joined session: the host's seat was offered here and this computer took it; the room is now hosted from it. */
  onTakenOver?: (room: StartedRoom) => void;
  /** A joined session in a browser without Plural on this computer: where to set it up when the host's seat is offered. */
  onSetup?: () => void;
  /** A joined session: the host's name, once the room says it. */
  onHost?: (name: string) => void;
  /** The sessions this one was branched from and into, when it has any. */
  family?: BranchNode | null;
  /** A hosted session: open another saved session of this computer. */
  onOpenSession?: (room: string) => void | Promise<unknown>;
  /** A hosted session: the host made a branch of it, to open now; answers why it did not open, if it did not. */
  onBranched?: (room: string) => Promise<string | null> | void;
  /** This computer's sessions with what they were forked from, for a prompt's versions. */
  versions?: VersionSession[];
  /** On screen now (a session in the background stays mounted, hidden). */
  active?: boolean;
}

/** Why a file a reply named did not open, in the person's language and naming the file. */
function fileProblem(path: string, error: unknown): string {
  const code = error instanceof DaemonError ? error.code : "";
  if (code === "no_file" && (isWholePath(path) || /^(?:~|\.\.)\//.test(path))) return t("There is no {path} on this computer: the agent named it but did not write it, or it was moved.", { path });
  if (code === "no_file") return t("There is no {path} in this folder: the agent named it but did not write it, or it was moved.", { path });
  if (code === "protected") return t("{path} may hold keys or passwords, so Plural does not open it.", { path });
  return t("{path} could not be opened.", { path });
}

// Loads with the first terminal opened.
const TerminalCard = lazy(() => import("./terminal/TerminalCard"));
// The same object each time, so the list is not asked for again.
const NO_FILE_QUERY = {};

/** How long the link to watch a session lets people in. */
const WATCHING_S = 86_400;

/** A link to copy for people: on the hosted web app from the desktop app, on this page in a browser. */
const shared = (link: string) => shareLink(link, shell().kind === "desktop" ? null : window.location);

export function SessionView(props: SessionViewProps) {
  // The page keeps one connection per session.
  return props.source.kind === "hosted" ? <Hosting {...props} hostLink={props.source.hosted.hostLink} /> : <Connected key={props.source.room} link={props.source.link} {...props} />;
}

function Hosting({ hostLink, ...props }: SessionViewProps & { hostLink: string }) {
  const [opened, setOpened] = useState(hostLink);
  const [ended, setEnded] = useState(false);
  const link = openedBy(opened, hostLink, ended);
  if (link !== opened) {
    setOpened(link);
    setEnded(false);
  }
  const closed = (reason: string | null) => {
    setEnded(true);
    props.onClosed(reason);
  };
  return <Connected key={link} link={parseLink(link)} {...props} onClosed={closed} />;
}

function Connected({ link, source, title, asked, name, onStop, onRestart, onDelete, onOpenSettings, onClosed, onReach, inChannel = false, onHandedOver, onLeave, onTrustHost, onTakenOver, onSetup, onHost, family = null, onOpenSession, onBranched, versions = [], active = true }: SessionViewProps & { link: JoinLink }) {
  const hosted = source.kind === "hosted" ? source.hosted : null;
  const room = hosted?.room ?? link.room;
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const live = useSession(link, name, (reason) => closed.current(reason), active);
  // Opening the room to others, or closing it to them. The relay can take some seconds to answer.
  const [reaching, setReaching] = useState(false);
  const [titleClipped, setTitleClipped] = useState(false);
  const own = useRef({ hosted, onReach });
  own.current = { hosted, onReach };
  const reach = useCallback(
    async (open: boolean): Promise<Hosted | null> => {
      const { hosted, onReach } = own.current;
      if (hosted === null) return null;
      setReaching(true);
      try {
        const now = await setReach(hosted, open);
        onReach?.(now);
        return now;
      } catch (error) {
        live.notify("danger", hosted.external ? t("This session runs in a terminal, which says who can reach it.") : reason(error));
        return null;
      } finally {
        setReaching(false);
      }
    },
    [live.notify],
  );
  // Whatever asks for an invite, the menu or a command, gets one that works on other computers.
  const sendOpen = useCallback(
    (command: Command): void => {
      if (command.type !== "invite.create" || own.current.hosted === null) return live.send(command);
      void reach(true).then((now) => now !== null && live.send(command));
    },
    [live.send, reach],
  );
  const session = { ...live, send: sendOpen };
  const appearance = useAppearance();
  // The question about another host's key; closed, it waits in the session.
  const [checking, setChecking] = useState(true);
  const [detailsWidth, setDetailsWidth] = useStoredWidth("plural.desktop.details.width", 352, 280, 560);
  const { projection, feed, connection, invite, send } = session;
  // The tools of the panel want more width than its pages: here the longest line of `git status` fits in the terminal.
  const [canvasWidth, setCanvasWidth] = useStoredWidth("plural.desktop.canvas.width", 600, 360, 1100);
  // Files a reply names, opened from this computer's copy of the session's folder: only its host has one.
  // The ones with changes not saved yet are open again after a reload.
  const [files, setFiles] = useState<CanvasDoc[]>(() => (hosted === null ? [] : unsavedFiles(room).map(({ path, text }) => fileDoc(path, text))));
  const phone = usePhone();
  const [panel, setPanel] = useState<Panel>(() => {
    let page = null;
    try {
      // On a phone the panel covers the chat, so a session never opens with it.
      if (!phone) page = pageOf(localStorage.getItem("plural.desktop.details"));
    } catch {
      // Opens without the panel.
    }
    const kept = page === null ? HIDDEN : openTab(HIDDEN, page);
    return files.length > 0 ? openTab(kept, "doc") : kept;
  });
  // The wide diff, read in the place of the chat; a tool opened over it takes that room back.
  const [diffOpen, setDiffOpen] = useState(false);
  const showTool = useCallback((tool: Tool) => {
    setPanel((current) => openTab(current, tool));
    setDiffOpen(false);
  }, []);
  const dropTool = useCallback((tool: Tool) => setPanel((current) => closeTool(current, tool)), []);
  // The documents of the session; every client reads the same feed, so everyone gets the same ones.
  const site = useMemo(() => siteFiles(feed.items), [feed.items]);
  const docs = useMemo(() => canvasDocs(feed.items, site), [feed.items, site]);
  const [docId, setDocId] = useState<string | null>(files.at(-1)?.id ?? null);
  // The documents with a tab, in the order they were opened.
  const [docTabs, setDocTabs] = useState<string[]>(() => files.map((item) => item.id));
  const everyDoc = useRef<CanvasDoc[]>([]);
  const pickDoc = useCallback((id: string) => {
    setDocId(id);
    setDocTabs((current) => withDocTab(current, id, everyDoc.current));
  }, []);
  const openDoc = useCallback((id: string) => {
    pickDoc(id);
    showTool("doc");
  }, []);
  // Web pages in tabs of this person's own, in the app on the computer the session runs on (ADR 0065).
  const browserRoom = shell().can.browser && hosted !== null ? room : null;
  useEffect(() => {
    if (browserRoom === null) return;
    session.lendBrowser((ask) => answerAsk(browserRoom, ask, () => showTool("preview")));
    return () => session.lendBrowser(null);
  }, [browserRoom]);
  // A link to this computer's own page opens in the session's browser, beside the chat; with a key held, where it always did.
  const openHere = (event: React.MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const url = link?.getAttribute("href") ?? "";
    if (browserRoom === null || !isLocal(url) || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const open = tabsOf(browserRoom).tabs.find((tab) => tab.url === url);
    if (open !== undefined) pickWebTab(browserRoom, open.id);
    else if (openWebTab(browserRoom, url) === null) return;
    showTool("preview");
  };
  const [severalFiles, setSeveralFiles] = useState<SeveralFiles | null>(null);
  // Shows the room's folder in Finder, and says so when it cannot.
  const reveal = (room: string) =>
    void shell()
      .reveal(room)
      .then((problem) => {
        if (problem !== "") session.notify("dim", t("The folder did not open: {problem}", { problem }));
      });
  const notifyRef = useRef(session.notify);
  notifyRef.current = session.notify;
  // A reply names a file before the agent writes it: a click meanwhile finds nothing yet.
  const runningRef = useRef(false);
  runningRef.current = projection.state.run !== null;
  const itemsRef = useRef(feed.items);
  itemsRef.current = feed.items;
  const openFile = useMemo((): FileOpener | null => {
    if (hosted === null) return null;
    const open: FileOpener = (path, line, how) => {
      void daemon()
        .sessionFile(room, path)
        .then((found) => {
          const doc = fileDoc(found.path, found.truncated ? `${found.text}\n…` : found.text, line);
          setFiles((current) => [...current.filter((item) => item.id !== doc.id), doc]);
          if (how === "done") endEdit(room, found.path);
          openDoc(doc.id);
          if ((how === "edit" || editOf(room, found.path) !== null) && !beginEdit(room, found)) notifyRef.current("dim", t("{path} cannot be changed here. Open it in your editor.", { path: found.path }));
        })
        .catch((error: unknown) => {
          if (how === "done") endEdit(room, path);
          const elsewhere = openedElsewhere(itemsRef.current, path);
          if (error instanceof DaemonError && error.matches.length > 0) setSeveralFiles({ asked: path, line, matches: error.matches, edit: how === "edit" });
          else if (error instanceof DaemonError && error.code === "binary")
            void shell()
              .openFile(room, path)
              .catch(String)
              .then((problem) => problem !== "" && notifyRef.current("dim", t("{path} could not be opened.", { path })));
          else if (error instanceof DaemonError && error.code === "no_file" && elsewhere !== null) open(elsewhere, line, how);
          else if (error instanceof DaemonError && error.code === "no_file" && runningRef.current)
            notifyRef.current("dim", t("That file is not there yet. The agent may still be writing it."));
          else notifyRef.current("dim", fileProblem(path, error));
        });
    };
    return open;
  }, [hosted === null, room, openDoc]);
  const shownDocs = useMemo(() => (files.length === 0 ? docs : [...docs, ...files]), [docs, files]);
  everyDoc.current = shownDocs;
  const openDocs = useMemo(() => {
    const open = docTabs.flatMap((id) => shownDocs.find((item) => item.id === id) ?? []);
    // Opened from the plus with no tab yet, it shows the newest one.
    return open.length > 0 ? open : shownDocs.slice(-1);
  }, [docTabs, shownDocs]);
  const closeDoc = (id: string) => {
    const at = openDocs.findIndex((item) => item.id === id);
    const left = openDocs.filter((item) => item.id !== id);
    setDocTabs(left.map((item) => item.id));
    if (left.length === 0) dropTool("doc");
    else if (id === docId || !left.some((item) => item.id === docId)) setDocId((left[at] ?? left.at(-1)!).id);
  };
  // A document that appears during the session opens for everyone; the ones already in the history wait for a click.
  const seenDocs = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!projection.ready) return;
    if (seenDocs.current === null) {
      seenDocs.current = new Set(docs.map((item) => item.id));
      return;
    }
    const fresh = docs.filter((item) => !seenDocs.current!.has(item.id));
    fresh.forEach((item) => seenDocs.current!.add(item.id));
    const next = fresh.filter((item) => item.auto).at(-1);
    if (next !== undefined) openDoc(next.id);
  }, [docs, projection.ready]);
  const canDraw = projection.me !== undefined && projection.me.role !== "viewer";
  const openBoard = () => {
    if (projection.state.board.open) showTool("board");
    else if (canDraw) send({ type: "board.open", open: true });
    else session.notify("dim", t("The board is closed. Someone who can prompt opens it."));
  };
  // Whoever opens the board, the agent too, opens it for the whole room, each time; anyone may still hide it.
  const lastBoardNotice = feed.items.filter((item) => item.kind === "notice" && item.action === "board").at(-1)?.id ?? null;
  const boardSeen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!projection.ready) return;
    if (boardSeen.current === undefined ? projection.state.board.open : lastBoardNotice !== null && lastBoardNotice !== boardSeen.current) showTool("board");
    boardSeen.current = lastBoardNotice;
  }, [lastBoardNotice, projection.ready]);
  useEffect(() => {
    if (!projection.state.board.open) dropTool("board");
  }, [projection.state.board.open]);
  // A site the host starts sharing opens for everyone; one that stops sharing closes for guests.
  const previewId = projection.state.preview?.id ?? null;
  const previewSeen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!projection.ready) return;
    if (previewSeen.current !== undefined && previewId !== null && previewId !== previewSeen.current) {
      showTool("preview");
      if (browserRoom !== null) pickWebTab(browserRoom, "shared");
    }
    if (previewId === null && projection.me?.role !== "host" && browserRoom === null) dropTool("preview");
    previewSeen.current = previewId;
  }, [previewId, projection.ready]);
  // Offline for a while means the room is not reachable: say why and offer to start it again.
  const [stuck, setStuck] = useState(false);
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    if (connection === "online") {
      setStuck(false);
      return;
    }
    const timer = setTimeout(() => setStuck(true), 8000);
    return () => clearTimeout(timer);
  }, [connection]);
  const state = projection.state;
  const me = projection.me;
  const isHost = me?.role === "host";
  // Named by the host to answer other people's tool calls, without being the host.
  const approver = !isHost && isApprover(state, projection.meId);
  useDefaultChatMode(room, state, isHost, connection === "online", send);
  const hostPerson = Object.values(state.participants).find((person) => person.role === "host") ?? null;
  // The person's own name: label() adds a role tag when two share a name, which reads oddly in a title.
  const hostName = hostPerson ? hostPerson.name : null;
  useEffect(() => {
    if (hostName !== null) onHost?.(hostName);
  }, [hostName]);
  const waiting = hosted === null && projection.waiting && connection === "online";

  // Lending this person's agent to the room: only a guest can, in a folder they pick.
  const setup = useSetupContext();
  const lending = useLending(room);
  const agentLabel = setup?.catalog?.presets.find((preset) => preset.id === setup.catalog?.current.preset)?.label ?? "agent";
  const lent = projection.meId !== null && state.helpers?.[projection.meId] !== undefined;
  useEffect(() => {
    // The room forgets a lender who disconnects, so say it again after every reconnect.
    if (hosted === null && lending !== null && !lent && connection === "online" && me?.role === "participant") send({ type: "helper.set", agent: agentLabel });
  }, [lending, lent, connection, me?.role, agentLabel]);
  const lend = async () => {
    const picked = await shell().pickFolder();
    if (picked === null) return;
    // The engine named the folder with an id; the path is what is kept and shown, and the id is found by it.
    rememberFolderId(picked.path, picked.folder);
    setLending(room, { folder: picked.path });
    setFlash(t("Lending your {agent} in {folder}", { agent: agentLabel, folder: picked.name }));
  };
  const stopLending = () => {
    setLending(room, null);
    if (lent) send({ type: "helper.set", agent: null });
  };
  const tasks = tasksFor(state, projection.meId);
  const [runs, setRuns] = useState<Record<string, TaskRun>>({});
  const stoppers = useRef(new Map<string, AbortController>());
  // A task the room closed (the run ended, the host stopped it) stops here too.
  useEffect(() => {
    for (const [id, controller] of stoppers.current) {
      if (!tasks.some((task) => task.id === id)) controller.abort();
    }
  }, [tasks.map((task) => task.id).join()]);
  // `asked`: this person pressed for it. One answered by itself opens no dialog over what they do.
  const take = async (taskId: string, text: string, question: boolean, asked: boolean) => {
    if (lending === null) {
      await lend();
      return;
    }
    const controller = new AbortController();
    stoppers.current.set(taskId, controller);
    setRuns((current) => ({ ...current, [taskId]: { lines: [], error: null } }));
    send({ type: "delegation.accept", delegation_id: taskId });
    try {
      const begin = (folder: string) => startRoom(folder, null, true);
      const local = await (asked ? withFolder(lending.folder, begin) : begin(lending.folder));
      const asker = hostName ?? "The host";
      const report = await runTask(parseLink(local.hostLink), name, question ? questionPrompt(text, asker) : taskPrompt(text, asker), (line) => {
        setRuns((current) => ({ ...current, [taskId]: { lines: [...(current[taskId]?.lines ?? []), line].slice(-20), error: null } }));
        send({ type: "delegation.progress", delegation_id: taskId, line: line.slice(0, 300) });
      }, controller.signal, question, () => {
        // The report is all it was for, unless this person has opened it.
        if (!wasOpened(local.room)) void stopRoom(local).catch(() => undefined);
      });
      send({ type: "delegation.finish", delegation_id: taskId, report: report.slice(0, 60_000) });
      notify(title || "Plural", question ? t("Your agent answered a question from the room.") : t("Your agent finished the task and reported back."));
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setRuns((current) => ({ ...current, [taskId]: { lines: current[taskId]?.lines ?? [], error: text } }));
      send({ type: "delegation.finish", delegation_id: taskId, error: text.slice(0, 500) });
    } finally {
      stoppers.current.delete(taskId);
    }
  };
  // A question is answered at once where this person said so; each is started here one time.
  const answered = useRef(new Set<string>());
  useEffect(() => {
    for (const task of tasks) {
      if (task.status !== "waiting" || answered.current.has(task.id) || !answersItself(task.kind, lending)) continue;
      answered.current.add(task.id);
      void take(task.id, task.task, true, false);
    }
  }, [tasks.map((task) => `${task.id}:${task.status}`).join(), lending?.answers]);
  const newerFiles = useNewerFiles(feed.items, active && hosted !== null);
  // What can be named after "@" here besides people: the files of the session's channel.
  const teamFiles = use(TeamFilesContext);
  const filesChannel = useFilesChannel(room, feed.items, active);
  const channelFiles = useFileList(filesChannel, NO_FILE_QUERY, teamFiles?.at ?? 0);
  const taskBanners =
    tasks.length > 0 ? (
      <>
        {tasks.map((task) => (
          <TaskBanner
            key={task.id}
            task={task}
            state={state}
            folder={lending?.folder ?? null}
            agent={agentLabel}
            run={runs[task.id] ?? null}
            onTake={() => void take(task.id, task.task, task.kind === "question", true)}
            onDecline={() => send({ type: "delegation.finish", delegation_id: task.id, declined: true })}
            onStop={() => stoppers.current.get(task.id)?.abort()}
          />
        ))}
      </>
    ) : null;
  // This computer's way in closes with its host, so the person goes on through the relay.
  const gone = hosted !== null && connection === "offline" && state.handover?.accepted === true;
  useEffect(() => {
    if (gone) onHandedOver?.();
  }, [gone]);
  const [flash, setFlash] = useState<string | null>(null);
  // The proposed prompt the host is rewording; it ends by itself once the proposal is gone.
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const editingProposal = editingProposalId === null ? null : (state.proposals[editingProposalId] ?? null);
  const submit = useSubmit({
    session,
    editing: editingProposal,
    onEdited: () => setEditingProposalId(null),
    onLeave: onLeave ?? onStop,
    flash: (text) => setFlash(text),
    onDraw: () => openBoard(),
  });
  const attachments = useAttachments(projection, session.request, session.adoptPicture);
  const [budget, setBudget] = useState<number | null>(() => readBudget(room));
  const usageAnchor = useRef<HTMLDivElement>(null);
  const typing = useTyping(me != null && me.role !== "viewer", send);
  const [quote, setQuote] = useState<{ text: string; key: number } | null>(null);
  const [reply, setReply] = useState<{ name: string; text: string; key: number } | null>(null);
  // A queued message back in the box: taken back to edit, or thrown away when the run was stopped.
  const [restore, setRestore] = useState<{ text: string; key: number } | null>(null);
  const putBack = (text: string) => setRestore((current) => ({ text, key: (current?.key ?? 0) + 1 }));
  const [queueBusy, setQueueBusy] = useState<string | null>(null);
  // Prompts this person took off the queue themselves: they are not handed back as lost.
  const takenOff = useRef(new Set<string>());
  const takeOff = async (promptId: string, edit: boolean, quiet = false) => {
    const entry = state.queue.find((queued) => queued.prompt_id === promptId);
    if (entry === undefined) return;
    takenOff.current.add(promptId);
    setQueueBusy(promptId);
    try {
      // The host says whether it was still waiting: one the agent already took is not put back.
      await session.request({ type: "queue.cancel", prompt_id: promptId });
      if (edit) putBack(entry.text);
    } catch (error) {
      takenOff.current.delete(promptId);
      if (!quiet) setFlash(reason(error));
    } finally {
      setQueueBusy(null);
    }
  };
  // One at a time, each as the host answers: a run may take some while this goes.
  const clearQueue = async () => {
    // One the agent took meanwhile is no failure here.
    for (const item of queued) if (item.author === null) await takeOff(item.id, false, true);
  };
  const ownQueued = useRef(new Map<string, string>());
  useEffect(() => {
    const now = new Map(state.queue.filter((entry) => entry.author_id === projection.meId).map((entry) => [entry.prompt_id, entry.text]));
    // Left the queue without reaching the agent and not taken off here: a stop threw it away, so the words come back.
    const lost = [...ownQueued.current].filter(([id]) => !now.has(id) && !takenOff.current.has(id) && !state.transcript.some((entry) => entry.id === id));
    if (lost.length > 0) putBack(lost.map(([, text]) => text).join("\n\n"));
    for (const id of takenOff.current) if (!now.has(id)) takenOff.current.delete(id);
    ownQueued.current = now;
  }, [state.queue]);
  const queued = useMemo<Queued[]>(
    () =>
      state.queue.map((entry) => {
        const held = feed.held[entry.prompt_id];
        const shown = held?.kind === "user" ? held : null;
        const mine = entry.author_id === projection.meId;
        const author = state.participants[entry.author_id];
        return {
          id: entry.prompt_id,
          text: shown?.text ?? entry.text,
          author: mine ? null : author ? label(state, author) : (shown?.name ?? entry.author_id),
          via: shown?.via ?? null,
          // A plugin's prompt or one with files cannot go back into the box whole.
          canEdit: mine && !shown?.via && (shown?.files?.length ?? 0) === 0,
          canRemove: mine || isHost,
        };
      }),
    [state.queue, state.participants, feed.held, projection.meId, isHost],
  );
  useShareSelection(projection.ready && active, connection, session.sendPresence);
  const selectionKey = JSON.stringify([...projection.selections]);
  const selectors: Selector[] = useMemo(
    () =>
      [...projection.selections]
        .filter(([id]) => id !== projection.meId)
        .map(([id, selection]) => ({ id, selection, name: state.participants[id] ? label(state, state.participants[id]!) : t("someone") })),
    [selectionKey, state.participants, projection.meId],
  );
  const typers = [...projection.typing]
    .filter((id) => id !== projection.meId)
    .map((id) => state.participants[id])
    .filter((person) => person !== undefined)
    .map((person) => label(state, person));
  const sendPrompt = (text: string): boolean => {
    const sent = submit(text, attachments.ids);
    if (sent.withFiles) attachments.take();
    if (sent.clear) typing.stop();
    return sent.clear;
  };
  const canAttach = connection === "online" && me !== null && me?.role !== "viewer";
  const commands = useMemo(() => [...pluginHints(state.commands), ...skillHints(state.skills)], [state.commands, state.skills]);
  const people = useMemo(() => [AGENT_MENTION, ...mentionable(state, projection.meId)], [state.participants, projection.meId]);
  // Every name a message can tag here, this person's own included, so tags show in colour in the timeline.
  const mentionNames = useMemo(() => [...people.map((person) => ({ name: person.label, me: false })), ...(projection.me ? [{ name: label(state, projection.me), me: true }] : [])], [people, projection.me]);
  // A new object on every render while a run goes on: kept the same while it says the same, so the timeline's memo holds.
  const latestActivity = activityOf(projection, feed);
  const activity = useMemo(() => latestActivity, [latestActivity?.kind, latestActivity?.text, latestActivity?.detail]);
  const running = state.run !== null;
  const prefs = usePreferences();
  const shownItems = useMemo(() => (prefs.showTools ? feed.items : feed.items.filter((item) => item.kind !== "tool")), [feed.items, prefs.showTools]);
  // Tell the person when the agent finishes or waits on them, if they asked for that.
  const wasRunning = useRef(running);
  const knownApprovals = useRef(new Set(Object.keys(state.approvals)));
  useEffect(() => {
    if (wasRunning.current && !running) notify(title || "Plural", t("The agent finished."), undefined, prefs.sounds);
    wasRunning.current = running;
  }, [running, title]);
  useEffect(() => {
    for (const [id, approval] of Object.entries(state.approvals)) {
      if (knownApprovals.current.has(id)) continue;
      knownApprovals.current.add(id);
      if (isHost) notify(title || "Plural", t("Waiting for your approval: {call}", { call: `${approval.call.name} ${approval.call.subject}`.trim() }), undefined, prefs.sounds);
    }
  }, [state.approvals, isHost, title]);
  // Branching: the host forks the session before a prompt, and the app opens the copy once the room
  // says it is made. A retry sends the same prompt again there.
  const [branchAsk, setBranchAsk] = useState<{ promptId: string | null; text: string | null; retry: boolean } | null>(null);
  const branchRef = useRef(branchAsk);
  branchRef.current = branchAsk;
  const canBranch = isHost && hosted !== null && onBranched !== undefined;
  const forkFrom = (promptId: string | null, text: string | null, retry: boolean) => {
    if (!canBranch || branchRef.current !== null) return;
    setBranchAsk({ promptId, text, retry });
    const named = text === null ? null : retry ? t("Retry of “{prompt}”", { prompt: oneLine(text, 48) }) : t("Branch before “{prompt}”", { prompt: oneLine(text, 44) });
    send({ type: "session.fork", before_prompt_id: promptId, ...(named === null ? {} : { title: named.slice(0, 200) }) });
  };
  useEffect(() => {
    const asked = branchRef.current;
    const made = session.forked;
    if (asked === null || made === null || made.beforePromptId !== asked.promptId) return;
    setBranchAsk(null);
    rememberBranch(made.room, { parent: room, at: asked.text === null ? null : oneLine(asked.text), retry: asked.retry, createdAt: new Date().toISOString() });
    if (asked.retry && asked.text !== null) queueResend(made.room, asked.text);
    onBranched?.(made.room);
  }, [session.forked]);
  useEffect(() => {
    if (branchAsk === null) return;
    // A refused fork says why in the feed; the buttons come back after a while either way.
    const timer = setTimeout(() => setBranchAsk(null), 20_000);
    return () => clearTimeout(timer);
  }, [branchAsk]);
  const branching = useMemo<Branching | null>(
    () => (canBranch ? { onBranch: (promptId, text, retry) => forkFrom(promptId, text, retry), pending: branchAsk?.promptId ? { promptId: branchAsk.promptId, retry: branchAsk.retry } : null } : null),
    [canBranch, branchAsk, send],
  );
  // A retry's or an edit's prompt goes out once the branch is up.
  useEffect(() => {
    if (hosted === null || !isHost || connection !== "online") return;
    const queued = takeResend(room);
    if (queued !== null) send({ type: "prompt.submit", text: queued.text, ...(queued.attachments.length > 0 ? { attachments: queued.attachments } : {}) });
  }, [hosted !== null, isHost, connection, room]);

  // The files on each message: pictures from this app's own bytes or fetched from the host once,
  // anything else as a card. A note that someone attached a file hides once the message shows it.
  const filesOf = useCallback(
    (promptId: string): FileRef[] | null => {
      const ids = session.promptFiles[promptId];
      if (ids === undefined) return null;
      return ids.map((id) => {
        const meta = state.attachments[id];
        const name = meta?.name ?? t("a file");
        return { id, name, size: meta?.size ?? null, image: looksLikePicture(name), url: session.pictures[id] ?? null, missing: session.missing[id] === true };
      });
    },
    [session.promptFiles, state.attachments, session.pictures, session.missing],
  );
  const hiddenNotes = useMemo(() => {
    const shown = new Set(Object.values(session.promptFiles).flat());
    return new Set(Object.entries(session.attachNotes).filter(([, id]) => shown.has(id)).map(([note]) => note));
  }, [session.promptFiles, session.attachNotes]);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  // Versions: an edited prompt lives on in forks cut before it; this session's own version of the
  // prompt it was cut before is the first prompt sent after the fork.
  const promptIds = useMemo(() => feed.items.filter((item) => item.kind === "user").map((item) => item.id), [feed.items]);
  const self = versions.find((entry) => entry.room === room) ?? null;
  const ownAnchor = self !== null && self.parent !== null && self.before !== null ? (self.anchor ?? anchorOf(promptIds, self.createdAt)) : null;
  useEffect(() => {
    if (ownAnchor !== null && self !== null && self.parent !== null) rememberAnchor(room, ownAnchor, { parent: self.parent, at: null, retry: false, createdAt: self.createdAt, before: self.before });
  }, [ownAnchor]);
  const kin = useMemo(() => versions.map((entry) => (entry.room === room ? { ...entry, anchor: ownAnchor } : entry)), [versions, room, ownAnchor]);
  const [switching, setSwitching] = useState<string | null>(null);
  useEffect(() => {
    if (switching === null) return;
    const timer = setTimeout(() => setSwitching(null), 20_000);
    return () => clearTimeout(timer);
  }, [switching]);
  useEffect(() => {
    if (!active) setSwitching(null);
  }, [active]);
  const versionStep = useCallback(
    (promptId: string) => {
      if (hosted === null || onOpenSession === undefined) return null;
      const list = versionsOf(room, promptId, kin);
      const index = list.findIndex((entry) => entry.room === room);
      if (list.length < 2 || index < 0) return null;
      return {
        index,
        total: list.length,
        busy: switching === promptId,
        onStep: (by: -1 | 1) => {
          const target = list[index + by];
          if (target === undefined) return;
          // Land on the same message, where it sits on screen now.
          const element = scroller.current?.querySelector<HTMLElement>(`[data-prompt-id="${CSS.escape(promptId)}"]`);
          const top = element && scroller.current ? element.getBoundingClientRect().top - scroller.current.getBoundingClientRect().top : 80;
          queueScroll(target.room, { promptId: target.promptId, top });
          setSwitching(promptId);
          void Promise.resolve(onOpenSession(target.room)).finally(() => setSwitching(null));
        },
      };
    },
    [hosted, onOpenSession, room, kin, switching],
  );

  // Editing your own prompt: fork the session right before it, open the fork and send the new text
  // there. The host's own sessions only: a guest cannot fork someone else's session.
  const canEdit = canBranch;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPending, setEditPending] = useState<(NonNullable<Editing["pending"]> & { made: string | null }) | null>(null);
  const editRef = useRef(editPending);
  editRef.current = editPending;
  const openEdit = async (made: string, pending: NonNullable<typeof editPending>) => {
    const problem = await onBranched?.(made);
    if (problem) setEditPending({ ...pending, made, busy: false, error: t("The new version was made but did not open: {reason}", { reason: problem }) });
    else setEditPending(null);
  };
  const sendEdit = async (promptId: string, draft: EditDraft) => {
    setEditingId(null);
    const previous = editRef.current;
    // The fork was made and only failed to open: open it again rather than make another.
    if (previous?.made && previous.promptId === promptId) {
      const pending = { ...previous, draft, busy: true, error: null };
      setEditPending(pending);
      await openEdit(previous.made, pending);
      return;
    }
    setEditPending({ promptId, draft, busy: true, error: null, made: null });
    try {
      if (state.run !== null) await session.request({ type: "run.abort" });
      await session.request({ type: "session.fork", before_prompt_id: promptId });
    } catch (error) {
      setEditPending({ promptId, draft, busy: false, made: null, error: t("Could not start a new version: {reason}", { reason: reason(error) }) });
    }
  };
  useEffect(() => {
    const pending = editRef.current;
    const made = session.forked;
    if (pending === null || !pending.busy || pending.made !== null || made === null || made.beforePromptId !== pending.promptId) return;
    const next = { ...pending, made: made.room };
    setEditPending(next);
    rememberBranch(made.room, { parent: room, at: oneLine(pending.draft.text), retry: false, edit: true, before: pending.promptId, createdAt: new Date().toISOString() });
    queueResend(made.room, pending.draft.text, pending.draft.files);
    void openEdit(made.room, next);
  }, [session.forked]);
  useEffect(() => {
    // The fork never came back: say so where the edit was, keeping the text.
    if (editPending === null || !editPending.busy) return;
    const timer = setTimeout(() => {
      const pending = editRef.current;
      if (pending?.busy) setEditPending({ ...pending, busy: false, error: t("The engine did not answer. Try again.") });
    }, 30_000);
    return () => clearTimeout(timer);
  }, [editPending?.busy]);
  // Putting files back: offered to the host on each message the agent changed files after.
  const [restoreBefore, setRestoreBefore] = useState<string | null>(null);
  const changedAfter = isHost && !running ? promptsBeforeChanges(feed.items).join(" ") : "";
  const restoring = useMemo<Restoring | null>(() => (changedAfter === "" ? null : { after: new Set(changedAfter.split(" ")), onRestore: setRestoreBefore }), [changedAfter]);
  const extras = useMemo<MessageExtras>(
    () => ({
      filesOf,
      fetch: session.fetchPicture,
      hidden: hiddenNotes,
      names: mentionNames,
      reply: me != null && me.role !== "viewer" ? (name, text) => setReply((current) => ({ name, text, key: (current?.key ?? 0) + 1 })) : null,
      openDoc,
      openPictures: (pictures, index) => setLightbox({ pictures, index }),
      versionsOf: versionStep,
      restoring,
      editing: canEdit
        ? {
            editingId,
            pending: editPending,
            running,
            online: connection === "online",
            onStart: (promptId) => {
              setEditPending(null);
              setEditingId(promptId);
            },
            onCancel: () => {
              setEditingId(null);
              setEditPending(null);
            },
            onSend: (promptId, draft) => void sendEdit(promptId, draft),
          }
        : null,
    }),
    [filesOf, hiddenNotes, versionStep, restoring, canEdit, editingId, editPending, running, state.run, connection, me?.role, mentionNames],
  );
  const meter = contextMeter(state);
  const others = Object.values(state.participants).filter((person) => person.id !== projection.meId);
  // What the person opens and hides is kept for the next session; what a lesson or a command shows is not.
  const movePanel = (next: Panel) => {
    setPanel(next);
    if (next.tab !== null && next.tab !== panel.tab) track("place_opened", { place: next.tab });
    const page = keptPage(next);
    try {
      if (page === null) localStorage.removeItem("plural.desktop.details");
      else localStorage.setItem("plural.desktop.details", page);
    } catch {
      // Only remembers whether the panel was open.
    }
    if (next.tab === "trace" && session.trace === null) session.openTrace();
  };
  const hideAll = () => movePanel(hidePanel(panel));
  const showTab = (tab: PanelTab) => {
    // The board opens for the whole room, and a closed one has to be asked for.
    if (tab === "board") return openBoard();
    movePanel(openTab(panel, tab));
    if (isTool(tab)) setDiffOpen(false);
  };
  usePhoneBack(active && panel.tab !== null, hideAll);
  usePhoneBack(active && diffOpen, () => setDiffOpen(false));
  // "/trace" asks for the trace from the box; the panel it shows in opens with it.
  useEffect(() => {
    if (session.trace?.waiting) setPanel((current) => openTab(current, "trace"));
  }, [session.trace?.tab, session.trace?.waiting]);
  // Git in the folder, where it is on this computer; read while the tab or the wide diff shows it.
  const changes = useChanges(shell().can.git ? (hosted?.room ?? null) : null, feed.items, panel.tab === "changes" || diffOpen);
  // A session without git here has no such tab: one that was kept from another session shows the people instead.
  const shown = panel.tab === "changes" && changes === null ? "people" : panel.tab;
  const firstPage = changes === null ? "people" : "changes";
  // A lesson's step is about this session: what it points at is brought in sight, and nothing lies over it. What the
  // person had open is not forgotten: the next session opens with it.
  const lessonAt = useContext(LessonPlace);
  useEffect(() => {
    if (!active || lessonAt === null) return;
    const { place } = lessonAt;
    if (place !== "session" && place !== "people" && place !== "changes" && place !== "tools") return;
    setDiffOpen(false);
    setPanel((current) => (place === "session" || (place === "changes" && changes === null) ? hidePanel(current) : openTab(current, place === "tools" ? firstPage : place)));
  }, [active, lessonAt]);
  // This person's own terminals, in the folder on this computer; a guest has no way to them (ADR 0043).
  const terminalRoom = shell().can.terminal ? (hosted?.room ?? null) : null;
  const terminals = useTerminals(terminalRoom);
  const canPreview = state.preview !== null || isHost;
  const available: Tool[] = [...(canPreview ? ["preview" as const] : []), ...(terminalRoom !== null ? ["terminal" as const] : []), "board", ...(shownDocs.length > 0 ? ["doc" as const] : [])];
  const webTabs = useBrowserTabs(browserRoom);
  const lively: Tool[] = [...(state.preview !== null || webTabs.tabs.some((tab) => tab.busy) ? ["preview" as const] : []), ...(terminals.list.some((item) => item.busy) ? ["terminal" as const] : [])];
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);
  const openDiff = (file: string | null, commit: string | null) => {
    setDiffTarget({ repo: changes?.active?.path ?? "", file, commit });
    setDiffOpen(true);
    // Below the wide layout (@4xl, 56rem) the list floats over everything, the diff too.
    const list = openTab(panel, "changes");
    movePanel((root.current?.clientWidth ?? 0) < 896 ? hidePanel(list) : list);
  };
  const openStory = () => {
    openDiff(null, null);
    setDiffTarget({ repo: changes?.active?.path ?? "", file: null, commit: null, told: true });
  };
  // What the agent was asked to open (ADR 0064). It waits until this session is on screen, and not for long.
  const goTo = useContext(OpenPlace);
  const [inviting, setInviting] = useState(false);
  const [reviewAsked, setReviewAsked] = useState(false);
  const reviewOpened = useCallback(() => setReviewAsked(false), []);
  const idleSince = useRef(0);
  useEffect(() => {
    if (!running) idleSince.current = Date.now();
  }, [running]);
  useEffect(() => {
    if (!active || !projection.ready || session.openings.length === 0) return;
    // The work can be sent only once the agent is done with it.
    const due = session.openings.filter(({ ask }) => ask.place !== "review" || !running);
    if (due.length === 0) return;
    session.opened(due);
    const missing = (text: string) => session.notify("dim", text);
    for (const opening of due) {
      const { place, target } = opening.ask;
      if (!isFresh(opening, Date.now(), place === "review" ? idleSince.current : 0)) continue;
      if (isOutside(place)) goTo === null ? missing(t("This opens only in the Plural app on the host's computer.")) : goTo(place, target ?? null, opening.ask.organization ?? null);
      else if (place === "file") openFile === null || target == null ? missing(t("Files open only on the computer where the session runs.")) : openFile(target, null);
      else if (place === "terminal" && terminalRoom === null) missing(t("The terminal opens only in the Plural app on the host's computer."));
      else if (place === "invite") hosted === null ? showTab("people") : setInviting(true);
      else if ((place === "changes" || place === "chapters" || place === "review") && changes === null) missing(t("The changes show only on the computer where the session runs."));
      else if (place === "chapters") openStory();
      else if (place === "review") {
        showTab("changes");
        setReviewAsked(true);
      } else {
        const tab = tabOf(place);
        if (tab !== null) showTab(tab);
      }
    }
  }, [active, projection.ready, session.openings, running]);
  const openFileHistory = (path: string) => {
    changes?.setView({ tab: "history", path });
    showTab("changes");
  };
  const scroller = useRef<HTMLDivElement>(null);
  const inviteToWatch = () => send({ type: "invite.create", role: "viewer", ttl_s: WATCHING_S, watching: true });
  const toggleTool = (tool: Tool) => {
    if (panel.tab !== tool) showTab(tool);
    else movePanel(toggleTab(panel, tool));
  };
  const [closing, setClosing] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [handing, setHanding] = useState<Participant | null>(null);
  // Matches the header's @xl/chat breakpoint (36rem), for the portaled more menu that container queries cannot reach.
  const headerRef = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = headerRef.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => setNarrow((entry?.borderBoxSize[0]?.inlineSize ?? 1000) < 576));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The header's toggles from the keyboard, in the session on screen only (hidden ones stay mounted).
  const root = useRef<HTMLDivElement>(null);
  const shortcut = useShortcutKeys();
  useShortcuts({
    board: () => onScreen(root.current) && toggleTool("board"),
    preview: () => onScreen(root.current) && canPreview && toggleTool("preview"),
    details: () => onScreen(root.current) && movePanel(panel.tab === null ? reopened(panel, firstPage) : hidePanel(panel)),
    terminal: (event) => terminalRoom !== null && !event.repeat && onScreen(root.current) && toggleTool("terminal"),
  });

  const requests = useKeepShown(waitingRequests(state, isHost, approver, projection.meId));
  const questioned = questionsFor(state, projection.meId).length > 0 || session.asks.length > 0;
  const editProposal = (proposal: ProposalView) => setEditingProposalId(proposal.id);
  useRequestKeys({
    root,
    waiting: questioned ? "other" : requests,
    approver,
    send,
    onEdit: editProposal,
    onType: () => root.current?.querySelector<HTMLTextAreaElement>('textarea[role="combobox"]')?.focus(),
    onTrace: () => movePanel(toggleTab(panel, "trace")),
  });

  useEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(timer);
  }, [flash]);

  const ownLast = useMemo(() => feed.items.filter((item) => item.kind === "user" && item.participantId === projection.meId).at(-1)?.id ?? null, [feed.items, projection.meId]);
  const follow = useFollowEnd(scroller, feed.items.at(-1)?.id ?? null, ownLast, room);

  // Switched here from another version of a message: put that message where it was on screen.
  useEffect(() => {
    const element = scroller.current;
    if (!active || element === null) return;
    const wanted = takeScroll(room, false);
    if (wanted === null) return;
    const id = wanted.promptId ?? ownAnchor;
    const target = id === null ? null : element.querySelector<HTMLElement>(`[data-prompt-id="${CSS.escape(id)}"]`);
    if (target === null) return;
    takeScroll(room, true);
    element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - wanted.top;
    follow.onScroll();
  }, [feed.items, active, ownAnchor]);

  useEffect(() => {
    if (invite !== null) {
      void shell().copy(shared(invite.link));
      setFlash(
        !invite.reusable
          ? t("Invite link copied (one use)")
          : invite.expiresAt === null
            ? t("Room link copied")
            : t("Link copied: anyone with it can watch until {time} and ask to write", { time: new Date(invite.expiresAt).toLocaleString(lang(), { weekday: "short", hour: "numeric", minute: "2-digit" }) }),
      );
      session.clearInvite();
    }
  }, [invite]);

  const copy = (text: string, what: string) => {
    void shell().copy(text);
    setFlash(t("{what} copied", { what }));
  };

  const route = (text: string) => routeOf(text, state, projection.meId);
  const draftRoute = route("x");
  const placeholder = inMentionMode(state) ? t("Message the room · @plrl asks the agent") : t("Ask the agent anything · / for commands · @ to mention");

  const empty = atStart(feed.items, running, projection.ready);
  // Until the host has sent the conversation, a skeleton of it stands in; not for a quick answer.
  const loadingState = !projection.ready && !waiting;
  const showSkeleton = useLoadingVisible(loadingState);
  const composerView = (
    <Composer
          draftKey={`session:${room}`}
          role={me?.role}
          people={people}
          commands={commands}
          placeholder={placeholder}
          disabled={connection === "online" ? (draftRoute.blocked ? t("You are watching this session") : null) : t("Connecting to the session…")}
          running={running}
          canStop={isHost}
          onSubmit={sendPrompt}
          editing={editingProposal}
          onCancelEdit={() => setEditingProposalId(null)}
          waiting={questioned || requests.length > 0}
          attachments={canAttach ? attachments : undefined}
          onOpenSettings={onOpenSettings}
          onStop={() => send({ type: "run.abort" })}
          onTyping={typing.activity}
          quote={quote}
          reply={reply}
          restore={restore}
          files={channelFiles.items ?? undefined}
          banner={<OpenFile value={openFile}><Requests state={state} items={feed.items} requests={requests} approver={approver} meId={projection.meId} asks={session.asks} send={send} answer={session.answer} onEdit={editProposal} extra={<>{me?.role === "viewer" ? <WatchingBanner asked={me.id in state.access_requests} online={connection === "online"} send={send} /> : null}{isHost && state.handover !== null ? <HandoverBanner offer={state.handover} send={send} /> : null}{taskBanners}<NewerFileBanners newer={newerFiles} onAgain={isHost && connection === "online" ? ({ file, latest }) => submit(againPrompt(file.id, file.name, latest)) : null} /><SpendBanners state={state} isHost={isHost} compacting={projection.compacting !== null} budget={budget} send={send} onRaise={() => usageAnchor.current?.querySelector<HTMLButtonElement>("button")?.click()} /><QueuedPrompts items={queued} busy={queueBusy} onEdit={(id) => void takeOff(id, true)} onRemove={(id) => void takeOff(id, false)} onClear={() => void clearQueue()} /></>} /></OpenFile>}
          footer={
            <>
  <ModelPicker room={room} agent={state.agent} disabled={!isHost || connection !== "online"} onDone={(text) => setFlash(text)} onSetUp={onOpenSettings} />
              {isHost ? (
                <Menu>
                  <Tip label={t("What the agent may do without asking: {mode}", { mode: t(PERMISSION_LABELS[state.permission_mode]) })} side="top">
                    <MenuTrigger render={<Button size="xs" variant="ghost-muted" data-tour="rights" className="min-w-0 shrink-[2] @max-xl/composer:w-6 @max-xl/composer:px-0" aria-label={t("Permission mode")} />}>
                      <ShieldIcon />
                      <span className="hidden truncate @xl/composer:inline">{sentenceCase(t(PERMISSION_LABELS[state.permission_mode]))}</span>
                    </MenuTrigger>
                  </Tip>
                  <MenuPopup align="start">
                    <MenuRadioGroup value={state.permission_mode} onValueChange={(value) => send({ type: "session.set_permission_mode", mode: value as typeof state.permission_mode })}>
                      {permissionModes(projection.sandbox).map((mode) => (
                        <MenuRadioItem key={mode} value={mode} closeOnClick>
                          {sentenceCase(t(PERMISSION_LABELS[mode]))}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuPopup>
                </Menu>
              ) : null}
              <ChatModeBadge state={state} isHost={isHost} send={send} />
              <div ref={usageAnchor} className="ms-auto flex shrink-0">
                <UsagePopover state={state} meter={meter} isHost={isHost} compacting={projection.compacting !== null} room={room} budget={budget} onBudget={setBudget} send={send} />
              </div>
            </>
          }
        />
  );

  return (
    <div ref={root} className="@container relative flex h-full min-h-0">
      {/* The chat keeps a readable width; the side panes give way before it does. */}
      <DropZone className="@container/chat relative flex min-w-[min(20rem,100%)] flex-1 flex-col" enabled={canAttach} onFiles={attachments.add}>
      {empty || appearance.behindChats ? <Backdrop strength={empty ? "full" : "quiet"} /> : null}
      <header ref={headerRef} className={cn("drag-region relative flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b px-(--workspace-gutter)", empty && "border-transparent")}>
        {/* The title keeps its room first: badges, avatars and labels drop out as the column narrows
            (container queries on the chat column), and the more menu carries what they said. */}
        <div className="no-drag flex min-w-0 flex-1 items-center gap-2 phone:gap-1.5">
          <BackButton />
          {/* The whole title on hover, when the header cut it short or the first prompt says more. */}
          <Tip label={<NameCardBody title={title} asked={asked} />} align="start" disabled={!titleClipped && (!asked || asked === title)} className="max-w-[min(26rem,80vw)]">
            <h1 className="name-fade min-w-12 shrink text-sm font-medium text-foreground phone:text-base" onPointerEnter={(event) => setTitleClipped(event.currentTarget.scrollWidth > event.currentTarget.clientWidth)}>
              {title}
            </h1>
          </Tip>
          {/* By the title: the editor button's chooser arrow, invisible until hovered, would leave a gap before it at the end. */}
          {connection === "online" && projection.ready ? <SealBadge state={state} hostKey={session.hostKey} meId={projection.meId} host={isHost} /> : null}
          {family !== null && onOpenSession ? <BranchesMenu family={family} room={room} onOpen={onOpenSession} /> : null}
          {hosted !== null ? (
            <Tip
              label={
                <span className="flex flex-col gap-1 py-1">
                  <span className="text-sm">{folderName(hosted.folder)}</span>
                  <span className="text-muted-foreground">{hosted.folder}</span>
                  <span className="text-muted-foreground">{t("Click to show it in Finder")}</span>
                </span>
              }
              className="max-w-80"
            >
              <Badge variant="outline" className="hidden max-w-52 shrink-0 gap-1 text-muted-foreground @xl/chat:inline-flex" render={<button type="button" onClick={() => reveal(hosted.room)} />}>
                <FolderIcon className="size-3" />
                <span className="truncate">{folderName(hosted.folder)}</span>
              </Badge>
            </Tip>
          ) : null}
          {hosted !== null ? (
            <OpenInEditor room={hosted.room} compact onProblem={(text) => session.notify("dim", text)} />
          ) : (
            <Badge variant="outline" className="hidden max-w-48 min-w-0 shrink gap-1.5 text-muted-foreground @xl/chat:inline-flex" title={t("You joined this session; it runs on the host's computer")}>
              <Avatar name={hostName ?? link.room} className="size-3" />
              <span className="truncate">{hostName ? t("Hosted by {name}", { name: hostName }) : t("Joined")}</span>
            </Badge>
          )}
          {connection !== "online" ? (
            <Badge variant={connection === "offline" ? "error" : "warning"} className="gap-1.5">
              <span className={cn("size-1.5 rounded-full", connection === "offline" ? "bg-destructive" : "bg-warning")} aria-hidden />
              {connection === "offline" ? t("Offline") : t("Connecting…")}
            </Badge>
          ) : null}
        </div>
        <div className="no-drag flex shrink-0 items-center gap-0.5">
          {others.length > 0 ? (
            <button type="button" className="me-1.5 hidden -space-x-1.5 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @2xl/chat:flex" title={others.map((person) => `${label(state, person)} (${person.role})`).join("\n")} aria-label={t("People")} onClick={() => showTab("people")}>
              {others.slice(0, 4).map((person) => (
                <Avatar key={person.id} name={label(state, person)} participant={person.id} className={cn("ring-2 ring-background", !person.connected && "opacity-40")} />
              ))}
              {others.length > 4 ? <span className="flex size-5 items-center justify-center rounded-full bg-muted text-3xs text-muted-foreground ring-2 ring-background tabular-nums">+{others.length - 4}</span> : null}
            </button>
          ) : null}
          {isHost && hosted !== null ? (
            <div className="me-1 flex">
              <Tip label={t("Anyone with the link can watch for 24 hours and ask to write")}>
                <Button size="sm" variant="outline" data-tour="link" className="rounded-e-none @max-lg/chat:w-7 @max-lg/chat:px-0" aria-label={t("Copy link")} onClick={inviteToWatch}>
                  {reaching ? <Spinner size="xs" /> : <LinkIcon />}
                  <span className="hidden @lg/chat:inline">{t("Copy link")}</span>
                </Button>
              </Tip>
            <Menu open={inviting} onOpenChange={setInviting}>
              <MenuTrigger render={<Button size="sm" variant="outline" data-tour="invites" className="-ms-px rounded-s-none px-1" aria-label={t("More ways to invite")} />}>
                <ChevronDownIcon className="size-3 opacity-60" />
              </MenuTrigger>
              <MenuPopup align="end" className="min-w-60">
                <MenuGroup>
                  <MenuGroupLabel>{t("Share this session")}</MenuGroupLabel>
                  {hosted.relayLink === null ? <p className="max-w-60 px-2 pb-1.5 text-xs text-muted-foreground">{t("Only this computer reaches it now. Copying a link opens it to others.")}</p> : null}
                  <MenuItem onClick={() => { send({ type: "invite.create", role: "participant", ttl_s: 3600 }); }}>
                    <UsersIcon /> {t("Copy a one-use invite to write")}
                  </MenuItem>
                  <MenuItem onClick={() => void reach(true).then((now) => now !== null && copy(shared(now.guestLink), t("Room link")))}>
                    <CopyIcon /> {t("Copy the room link")}
                  </MenuItem>
                </MenuGroup>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setRevoking(true)}>
                  <RotateCcwIcon /> {t("Reset the links…")}
                </MenuItem>
                {hosted.relayLink === null || hosted.hostLink === hosted.relayLink || hosted.external || inChannel ? null : (
                  <MenuItem variant="destructive" onClick={() => setClosing(true)}>
                    <WifiOffIcon /> {t("Close the session to others…")}
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
            </div>
          ) : null}
          {panel.tab === null ? (
            <Tip label={t("Session details")} keys={shortcut("details")}>
              <Button size="icon-sm" variant="ghost" data-tour="details" aria-label={t("Session details")} aria-expanded={false} onClick={() => movePanel(reopened(panel, firstPage))}>
                <PanelRightIcon />
                {lively.length > 0 ? <span className="absolute end-1 top-1 size-1.5 rounded-full bg-success ring-2 ring-background" aria-hidden /> : null}
              </Button>
            </Tip>
          ) : null}
          <Menu>
            <Tip label={t("More")}>
              <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={t("More")} />}>
                <EllipsisIcon />
              </MenuTrigger>
            </Tip>
            <MenuPopup align="end" className="min-w-64">
              {/* What the header drops at narrow widths stays one click away here. */}
              {narrow ? (
              <>
                {hosted !== null && shell().can.reveal ? (
                  <MenuItem onClick={() => reveal(hosted.room)}>
                    <FolderIcon /> <span className="min-w-0 flex-1 truncate">{folderName(hosted.folder)}</span>
                    <span className="text-2xs text-muted-foreground">{t("Show in Finder")}</span>
                  </MenuItem>
                ) : hostName ? (
                  <div className="px-2 py-1.5 text-xs text-muted-foreground">{t("Hosted by {name}", { name: hostName })}</div>
                ) : null}
                {others.length > 0 ? (
                  <MenuItem onClick={() => showTab("people")}>
                    <UsersIcon /> {others.length === 1 ? t("1 other person here") : t("{count} other people here", { count: String(others.length) })}
                  </MenuItem>
                ) : null}
                <MenuSeparator />
              </>
              ) : null}
              {isHost ? (
                <>
                  {/* The room's settings sit beside the session, in its panel, where they stay in sight. */}
                  <MenuItem onClick={() => showTab("people")}>
                    <Settings2Icon /> {t("Room settings")}
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : null}
              {hosted !== null && !narrow ? (
                <MenuItem onClick={() => reveal(hosted.room)}>
                  <FolderIcon /> {t("Show the folder")}
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => showTab("trace")}>{t("Trace of this session")}</MenuItem>
              <MenuItem onClick={() => showTab("plugins")}>{t("Plugins")}</MenuItem>
              {isHost ? (
                <MenuItem onClick={() => (canBranch ? forkFrom(null, null, false) : send({ type: "session.fork" }))}>
                  <GitForkIcon /> {t("Fork into a new session")}
                </MenuItem>
              ) : null}
              {hosted === null && me?.role === "participant" ? (
                <>
                  <MenuSeparator />
                  {lending === null ? (
                    <MenuItem onClick={() => void lend()}>
                      <HandHelpingIcon /> {t("Lend my agent…")}
                    </MenuItem>
                  ) : (
                    <>
                      <MenuCheckboxItem checked={lending.answers === true} onCheckedChange={(on) => setLending(room, { ...lending, answers: on })}>
                        {t("Answer questions without asking me")}
                      </MenuCheckboxItem>
                      <MenuItem onClick={stopLending}>
                        <HandHelpingIcon /> {t("Stop lending my agent")}
                      </MenuItem>
                    </>
                  )}
                </>
              ) : null}
              {hosted === null && onLeave ? (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={onLeave}>
                    <DoorOpenIcon /> {t("Leave this session")}
                  </MenuItem>
                </>
              ) : null}
              {isHost && hosted !== null && (!hosted.external || shell().kind === "desktop") ? (
                <>
                  <MenuSeparator />
                  {hosted.external ? null : (
                    <MenuItem onClick={onStop}>
                      <PowerIcon /> {t("Stop hosting")}
                    </MenuItem>
                  )}
                  {shell().kind === "desktop" ? (
                    <MenuItem variant="destructive" onClick={onDelete}>
                      <Trash2Icon /> {t("Delete for everyone…")}
                    </MenuItem>
                  ) : null}
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      </header>

      {session.stranger !== null ? (
        <div className="relative mx-auto mt-3 flex w-[calc(100%-2*var(--workspace-gutter))] max-w-(--chat-content-max-width) items-center gap-3 rounded-xl bg-card/90 p-3 text-sm ring-1 ring-warning/30 backdrop-blur-sm">
          <LockOpenIcon className="size-4 shrink-0 text-warning" />
          <p className="min-w-0 flex-1 font-medium">{t("Another computer answers for this session")}</p>
          <Button size="sm" variant="outline" onClick={() => setChecking(true)}>
            {t("Check the code…")}
          </Button>
        </div>
      ) : stuck ? (
        <div className="relative mx-auto mt-3 flex w-[calc(100%-2*var(--workspace-gutter))] max-w-(--chat-content-max-width) items-start gap-3 rounded-xl bg-card/90 p-3 ring-1 ring-warning/30 backdrop-blur-sm">
          <WifiOffIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium">{session.refusal !== null ? t("The host did not let you in") : hosted === null ? (hostName ? t("{name} is not answering", { name: hostName }) : t("The host is not answering")) : t("This session cannot be reached")}</p>
            <p className="text-xs text-muted-foreground">
              {session.refusal !== null
                ? t(session.refusal)
                : hosted === null
                ? t("The session runs on their computer, so it is back when they are. Plural keeps trying.")
                : t("The Plural relay keeps up to five open sessions per computer, and its host may have lost the connection. Starting it again usually fixes it; your history stays.")}
            </p>
          </div>
          {hosted === null ? (
            onLeave ? (
              <Button size="sm" variant="outline" onClick={onLeave}>
                <DoorOpenIcon /> {t("Leave")}
              </Button>
            ) : null
          ) : (
          <Button
            size="sm"
            disabled={restarting}
            onClick={async () => {
              setRestarting(true);
              try {
                await onRestart();
              } finally {
                setRestarting(false);
              }
            }}
          >
            {restarting ? <Spinner size="sm" /> : <RotateCcwIcon />} {t("Start again")}
          </Button>
          )}
        </div>
      ) : null}
      {waiting ? <Knocking host={hostName} room={link.room} pairing={projection.pairing} onLeave={onLeave ? () => closed.current(null) : undefined} /> : null}
      {hosted === null && onTakenOver !== undefined && !isHost && projection.ready && state.handover !== null && state.handover.participant_id === projection.meId ? (
        <TakeOverDialog offer={state.handover} state={state} address={session.address} send={send} onTakenOver={onTakenOver} {...(onSetup === undefined ? {} : { onSetup })} />
      ) : null}
      {loadingState ? (
        <div className="relative min-h-0 flex-1 overflow-hidden" aria-busy="true">{showSkeleton ? <FeedSkeleton rows={5} /> : null}</div>
      ) : null}
      {empty && !waiting ? (
        <div className="relative flex min-h-0 flex-1 flex-col justify-center pb-10">
          <EmptyState folder={hosted !== null ? folderName(hosted.folder) : hostName ? t("Hosted by {name}", { name: hostName }) : t("Joined")} agent={state.agent} note={hosted?.note ?? null} guest={hosted === null} />
          {composerView}
        </div>
      ) : null}
      <div
        ref={scroller}
        data-quotable
        className={cn("relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]", (empty || waiting || loadingState) && "hidden")}
        onScroll={follow.onScroll}
        onClickCapture={openHere}
      >
        <SelectionLayer selectors={selectors} version={shownItems} />
        <EditorRoom value={hosted?.room ?? null}>
        <OpenFile value={openFile}>
          <Timeline paused={!active} items={shownItems} meId={projection.meId} activity={activity} branching={branching} extras={extras} agent={state.agent || null} />
        </OpenFile>
        </EditorRoom>
      </div>
      {empty || waiting || loadingState ? null : (
        <div className="relative h-0 shrink-0">
          <ToEnd follow={follow} className="bottom-2" />
        </div>
      )}
      {typers.length > 0 ? (
        // Takes no room of its own, so the feed does not jump each time someone starts or stops.
        <div className="pointer-events-none relative h-0 shrink-0" aria-live="polite">
          {/* In the chat's own column, just above the box, where the eye already is. */}
          <div className="absolute inset-x-0 bottom-1 z-10 mx-auto w-full max-w-(--chat-content-max-width) px-(--workspace-gutter)">
            <p className="ms-2 w-fit rounded-md bg-background/80 px-1.5 text-xs text-muted-foreground backdrop-blur-sm">
              {typers.length > 2 ? t("{count} people are typing…", { count: String(typers.length) }) : typers.length === 1 ? t("{names} is typing…", { names: typers[0]! }) : t("{names} are typing…", { names: typers.join(` ${t("and")} `) })}
            </p>
          </div>
        </div>
      ) : null}
      <QuoteButton enabled={active && me != null && me.role !== "viewer"} onQuote={(text) => setQuote((current) => ({ text, key: (current?.key ?? 0) + 1 }))} />
      <FileChoice
        files={severalFiles}
        onClose={() => setSeveralFiles(null)}
        onPick={(path, asked) => {
          setSeveralFiles(null);
          openFile?.(path, asked.line, asked.edit ? "edit" : undefined);
        }}
      />
      <Lightbox state={lightbox} onIndex={(index) => setLightbox((current) => (current === null ? null : { ...current, index }))} onClose={() => setLightbox(null)} />

      {flash !== null ? (
        <div className="pointer-events-none absolute start-0 end-0 bottom-28 z-40 flex justify-center">
          <div className="dropdown-glass flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs shadow-lg">
            <CheckIcon className="size-3.5 text-success" />
            {flash}
          </div>
        </div>
      ) : null}

      {!waiting && showsSteps(state.steps ?? [], state.run !== null) ? <StepsBar steps={state.steps ?? []} working={state.run !== null} behind={leftRunning(state.background ?? [], state.run !== null)} /> : null}
      {empty || waiting || !prefs.crewStrip ? null : <CrewStrip items={feed.items} />}
      {empty || waiting ? null : composerView}
      </DropZone>
      {diffOpen && changes !== null ? (
        <EditorRoom value={hosted?.room ?? null}>
          <OpenFile value={openFile}>
            <DiffPane
              changes={changes}
              target={diffTarget}
              onOpen={openDiff}
              onHistory={openFileHistory}
              onClose={() => setDiffOpen(false)}
              width={canvasWidth}
              onWidth={setCanvasWidth}
              story={{ running: state.run !== null, ask: session.ask, onAsk: (text) => {
                follow.pinned.current = true;
                submit(text);
                setFlash(t("The agent has it. Its answer comes in the chat."));
              } }}
              beside={shown === null ? "0px" : `max(17.5rem, min(${detailsWidth}px, 45%))`}
            />
          </OpenFile>
        </EditorRoom>
      ) : null}
      {shown !== null ? (
        // Below the wide layout the panel floats over the chat; a click beside it puts it away.
        <button type="button" tabIndex={-1} aria-hidden className={cn("absolute inset-0 z-20 cursor-default bg-black/8 dark:bg-black/30", isTool(shown) ? "@2xl:hidden" : "@4xl:hidden")} onClick={hideAll} />
      ) : null}
      {shown !== null ? (
        <SessionPanel
          panel={{ ...panel, tab: shown }}
          onTab={showTab}
          onCloseTool={(tool) => movePanel(closeTool(panel, tool))}
          onClose={hideAll}
          hasChanges={changes !== null}
          available={available}
          browser={browserRoom !== null}
          running={lively}
          width={isTool(shown) ? canvasWidth : detailsWidth}
          onWidth={isTool(shown) ? setCanvasWidth : setDetailsWidth}
          actions={
            shown === "board" && state.board.open && canDraw ? (
              <Button size="xs" variant="ghost-muted" onClick={() => send({ type: "board.open", open: false })}>
                {t("Close for everyone")}
              </Button>
            ) : null
          }
        >
          {!isTool(shown) ? (
            <ReviewAsked value={{ asked: reviewAsked, onOpened: reviewOpened }}>
            <DetailsPage
              tab={shown}
              onTab={showTab}
              projection={projection}
              isHost={isHost}
              send={send}
              skillHits={session.skillHits}
              trace={session.trace}
              onTrace={session.openTrace}
              items={feed.items}
              changes={changes}
              said={shown === "changes" ? lastReply(feed) : ""}
              onOpenDiff={openDiff}
              onOpenStory={openStory}
              onSessionEnded={onStop}
              onHandover={inChannel ? undefined : setHanding}
              onInvite={isHost && hosted !== null ? inviteToWatch : null}
              inviting={reaching}
            />
            </ReviewAsked>
          ) : shown === "terminal" ? (
            terminalRoom === null ? null : (
              <Suspense fallback={null}>
                <TerminalCard
                  room={terminalRoom}
                  active={active}
                  onEmpty={() => dropTool("terminal")}
                  onQuote={connection === "online" ? (text) => setQuote((current) => ({ text, key: (current?.key ?? 0) + 1 })) : null}
                  onOpen={(server) => {
                    const url = `http://localhost:${server.port}${server.path}`;
                    const open = tabsOf(terminalRoom).tabs.find((tab) => tab.url === url);
                    if (open === undefined) openWebTab(terminalRoom, url);
                    else pickWebTab(terminalRoom, open.id);
                    showTool("preview");
                  }}
                />
              </Suspense>
            )
          ) : (
            <EditorRoom value={hosted?.room ?? null}>
              <OpenFile value={openFile}>
                <ToolPane
                  tool={shown}
                  docs={shownDocs}
                  docId={docId}
                  openDocs={openDocs}
                  onDoc={pickDoc}
                  onCloseDoc={closeDoc}
                  browser={browserRoom}
                  onToolEmpty={() => dropTool("preview")}
                  site={site}
                  selectors={selectors}
                  onAsk={(text) => {
                    follow.pinned.current = true;
                    submit(text);
                  }}
                  projection={projection}
                  items={feed.items}
                  isHost={isHost}
                  pictures={session.pictures}
                  fetchPicture={session.fetchPicture}
                  send={send}
                  sendPresence={session.sendPresence}
                  openPreview={session.openPreview}
                  notify={(text) => session.notify("warn", text)}
                  flash={(text) => setFlash(text)}
                />
              </OpenFile>
            </EditorRoom>
          )}
        </SessionPanel>
      ) : null}
      {changes !== null ? <DiscardDialog changes={changes} /> : null}
      <RestoreDialog
        files={restoreBefore === null ? null : filesAfter(feed.items, restoreBefore)}
        onClose={() => setRestoreBefore(null)}
        onRestore={() => {
          if (restoreBefore !== null) send({ type: "files.restore", before_prompt_id: restoreBefore });
          setRestoreBefore(null);
        }}
      />
      <Dialog open={isHost && handing !== null} onOpenChange={(open) => !open && setHanding(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Hand the host to {name}?", { name: handing?.name ?? "" })}</DialogTitle>
            <DialogDescription>
              {t("The whole session moves to {name}'s computer: the conversation, the files and the room link stay as they are. Their agent works there with their own model key, and what it runs, it runs on their computer. You stay in the room as a participant. They have to say yes first, and you can take the offer back until they do.", { name: handing?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setHanding(null)}>
              {t("Cancel")}
            </Button>
            <Button
              onClick={() => {
                if (handing !== null) send({ type: "host.handover_offer", participant_id: handing.id });
                setHanding(null);
              }}
            >
              {t("Hand over the host")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog open={closing} onOpenChange={setClosing}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Close the session to others?")}</DialogTitle>
            <DialogDescription>{t("Everyone on another computer is disconnected, and the agent goes on here. Their links work again if you share the session again; to end that, revoke the links or remove the person.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setClosing(false)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setClosing(false);
                void reach(false).then((now) => now !== null && setFlash(t("Only this computer reaches the session now")));
              }}
            >
              {t("Close to others")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {session.stranger !== null ? <NewHostDialog hostKey={session.stranger} open={active && checking} onClose={() => setChecking(false)} onTrust={onTrustHost ? () => onTrustHost(session.stranger!) : null} onLeave={onLeave ?? onStop} /> : null}
      <Dialog open={revoking} onOpenChange={setRevoking}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Reset the links?")}</DialogTitle>
            <DialogDescription>{t("Every link given out stops working: the link to watch, one-use invites and the room link. People already in the session stay; the next copied link is a new one.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRevoking(false)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                send({ type: "link.revoke" });
                setRevoking(false);
                setFlash(t("Links reset"));
              }}
            >
              {t("Reset links")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function EmptyState({ folder, agent, note, guest = false }: { folder: string; agent: string; note: string | null; guest?: boolean }) {
  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col items-center gap-2 px-(--workspace-gutter) pb-5 text-center">
      <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-foreground/10 px-2 py-0.5 text-2xs font-medium text-foreground/80 backdrop-blur-sm">{folder}</span>
      <h2 className="text-3xl font-bold text-foreground dark:drop-shadow-[0_2px_12px_rgb(0_0_0/40%)]">{t("What should we build?")}</h2>
      <p className="max-w-md text-sm text-pretty text-foreground/70">
        {guest
          ? agent
            ? t("You are in. {agent} works on the host's computer; the host approves what it does.", { agent })
            : t("You are in. The host approves what the agent does.")
          : agent
            ? t("{agent} works in this folder. Invite your team from the header; you approve what the agent does.", { agent })
            : t("Invite your team from the header; you approve what the agent does.")}
      </p>
      {note ? <p className="max-w-md text-xs text-warning-foreground">{note}</p> : null}
    </div>
  );
}

/** A guest at the door: the host decides who comes in through the room link. */
// The code the computer's dialog shows for this device: a yes there is for this one only.
function DeviceCode() {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    void deviceFingerprint().then(setCode, () => undefined);
  }, []);
  return (
    <p className="mx-auto max-w-sm text-sm text-muted-foreground">
      {t("The dialog should show {code}. Deny any other code.", { code: code ?? "…" })}
    </p>
  );
}

function Knocking({ host, room, pairing, onLeave }: { host: string | null; room: string; pairing: boolean; onLeave?: () => void }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-6 pb-10 text-center">
      <div className="knock-door relative flex items-end gap-1">
        <Critter name={room} mood="working" size={64} />
        <span className="knock-rings absolute -end-3 top-2" aria-hidden>
          <span />
          <span />
        </span>
      </div>
      <div className="space-y-1.5">
        <h2 className="text-2xl font-bold text-foreground">{pairing ? t("Confirm on your computer") : t("Knocking")}</h2>
        <p className="mx-auto max-w-sm text-sm text-muted-foreground">
          {pairing ? t("This is your session. Say yes in the dialog on the computer that runs it, and this device will be you there from now on.") : host ? t("{host} lets people in from this room link. This opens as soon as they say yes.", { host }) : t("The host lets people in from this room link. This opens as soon as they say yes.")}
        </p>
        {pairing ? <DeviceCode /> : null}
      </div>
      {onLeave ? (
        <Button size="sm" variant="ghost-muted" onClick={onLeave}>
          {t("Cancel")}
        </Button>
      ) : null}
    </div>
  );
}
