// The person's own terminals, a tab of the session's panel. Only the host has it, and nothing of it reaches the
// room: what the agent should see is quoted into a message by hand.
import { ArrowUpIcon, FolderXIcon, GlobeIcon, LockIcon, RotateCcwIcon, SquareTerminalIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { quotable, type Server } from "~/lib/terminalText";
import { cn } from "~/lib/utils";
import { closeTerminal, forgetProblem, openTerminal, pickTerminal, useTerminals, type TerminalProblem } from "~/session/terminals";
import { useDark } from "~/state/appearance";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { NewTabButton, TabStrip } from "../ui/tab-strip";
import { Tip } from "../ui/tip";
import { fontsReady, hideOthers, keepScreen, Screen, screenOf, type Selection } from "./screen";

interface TerminalCardProps {
  room: string;
  /** The session is on screen: what is not on screen draws nothing. */
  active: boolean;
  /** Puts text into the message being written; null when there is no writing now. */
  onQuote: ((text: string) => void) | null;
  /** Opens the page of a server that runs in one of them. */
  onOpen: (server: Server) => void;
  /** The last of them closed: there is nothing left to show. */
  onEmpty: () => void;
}

export default function TerminalCard({ room, active, onQuote, onOpen, onEmpty }: TerminalCardProps) {
  const state = useTerminals(room);
  const dark = useDark();
  const card = useRef<HTMLDivElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [server, setServer] = useState<Server | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [awake, setAwake] = useState(!document.hidden);
  const current = useRef<Screen | null>(null);
  const live = state.list.find((item) => item.id === state.active) ?? null;

  useEffect(() => {
    let alive = true;
    void fontsReady().then(() => alive && setReady(true));
    // Drawing slows down in a window nobody sees, and a program would wait for it: it is let go meanwhile.
    const seen = () => setAwake(!document.hidden);
    document.addEventListener("visibilitychange", seen);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", seen);
    };
  }, []);

  // What had the keys gives them back to the message: left to the page, a "y" would answer a request.
  useLayoutEffect(() => {
    const element = card.current;
    const session = element?.closest("[data-session]");
    return () => {
      if (element?.contains(document.activeElement)) session?.querySelector<HTMLTextAreaElement>('textarea[role="combobox"]')?.focus();
    };
  }, []);

  const shown = active && awake && ready;
  const watch = (screen: Screen) => {
    if (current.current !== screen && current.current !== null) {
      current.current.onSelection = () => undefined;
      current.current.onServer = () => undefined;
    }
    current.current = screen;
    screen.onSelection = setSelection;
    screen.onServer = setServer;
    setServer(screen.server);
    setSelection(null);
  };
  const adding = useRef(false);
  const add = async (instead: string | null = null) => {
    const where = place.current;
    if (where === null || adding.current) return;
    adding.current = true;
    // Drawn before its shell starts, so the shell starts at the size it has and the prompt is not drawn twice.
    const screen = new Screen(dark);
    hideOthers(where, null);
    screen.show(where);
    watch(screen);
    const opened = await openTerminal(room, screen.size, (id) => keepScreen(id, screen), instead);
    adding.current = false;
    if (!opened) {
      screen.dispose();
      current.current = null;
    } else if (!where.isConnected) screen.hide(); // The card went while the shell started.
  };

  // What is picked is drawn while it can be seen, and nothing else is.
  useEffect(() => {
    const where = place.current;
    if (where === null || state.opening) return;
    if (!shown || state.active === null) {
      hideOthers(where, null);
      return;
    }
    const screen = screenOf(state.active, dark);
    hideOthers(where, screen);
    watch(screen);
    screen.show(where);
    screen.focus();
  }, [shown, state.active, state.opening]);
  useEffect(() => {
    const where = place.current;
    return () => {
      if (where !== null) hideOthers(where, null);
    };
  }, []);
  useEffect(() => {
    for (const item of state.list) screenOf(item.id, dark).look(dark);
  }, [dark]);

  const had = useRef(false);
  if (state.list.length > 0) had.current = true;
  const emptied = had.current && state.list.length === 0;
  useEffect(() => {
    if (emptied) onEmpty();
  }, [emptied]);
  // With nothing in it yet, the first one opens by itself.
  const first = shown && !had.current && state.loaded && state.list.length === 0 && !state.opening && state.problem === null;
  useEffect(() => {
    if (first) void add();
  }, [first]);

  const close = (id: string) => {
    if (state.list.find((item) => item.id === id)?.busy) setEnding(id);
    else closeTerminal(room, id);
  };
  const quoted = selection === null ? "" : quotable(selection.text);

  return (
    <div ref={card} data-terminal className="@container/terminal flex min-h-0 flex-1 flex-col overflow-clip bg-card dark:bg-[rgb(10_12_18)]">
      <div className="flex h-10 shrink-0 items-center gap-1 px-2.5">
        <TabStrip
          label={t("Terminals")}
          picked={state.active}
          onPick={(id) => (id === state.active ? current.current?.focus() : pickTerminal(room, id))}
          onClose={close}
          tabs={state.list.map((item) => ({ id: item.id, title: item.title, over: item.exit !== null, icon: item.busy ? <span className="size-1.5 shrink-0 rounded-full bg-success" aria-label={t("running")} /> : null }))}
        >
          <NewTabButton label={t("New terminal")} disabled={state.opening} onClick={() => void add()} />
        </TabStrip>
        <span className="grow" />
        <Tip label={t("Nobody else in the session sees it or can ask for it, and the agent does not read it.")}>
          <span className="flex h-5 shrink-0 items-center gap-1 rounded-md bg-foreground/8 px-1.5 text-2xs font-medium text-muted-foreground">
            <LockIcon className="size-3" /> {t("only you")}
          </span>
        </Tip>
        {server !== null ? (
          <Tip label={t("Only you see the page, in a tab of the browser")}>
            <Button size="xs" variant="ghost-muted" className="animate-fade-in bg-primary/15 text-foreground" onClick={() => onOpen(server)}>
              <GlobeIcon /> <span className="hidden tabular-nums @md/terminal:inline">localhost:{server.port}</span> {t("Open")}
            </Button>
          </Tip>
        ) : null}
      </div>
      {state.problem !== null && state.list.length > 0 ? (
        <div role="alert" className="mx-3 mb-2 flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
          <p className="min-w-0 flex-1 text-pretty break-words">{problemText(state.problem)}</p>
          <button type="button" aria-label={t("Close")} onClick={() => forgetProblem(room)}>
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
      <div ref={place} className="relative min-h-0 flex-1">
        {!ready || (state.list.length === 0 && state.problem === null && state.opening) ? <Spinner size="sm" className="absolute end-4 bottom-4 text-muted-foreground" /> : null}
        {selection !== null && quoted !== "" && onQuote !== null ? (
          <button
            type="button"
            // The selection stays: a press that takes the focus would clear it first.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              onQuote(quoted);
              current.current?.clearSelection();
            }}
            style={{ top: `clamp(4px, ${Math.round(selection.bottom) + 10}px, 100% - 44px)` }}
            className="dropdown-glass absolute start-4 z-10 flex h-8 max-w-[calc(100%-2rem)] animate-reveal items-center gap-1.5 rounded-lg px-3 text-xs shadow-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ArrowUpIcon className="size-3.5 shrink-0" />
            <span className="shrink-0 font-medium">{t("Add to the message")}</span>
            <span className="truncate text-muted-foreground">· {t("everyone in the session will see it")}</span>
          </button>
        ) : null}
        {state.list.length === 0 && state.problem !== null ? (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center">
            <span className="mb-2 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground ring-1 ring-border">{state.problem.problem === "folder" ? <FolderXIcon className="size-5" /> : <SquareTerminalIcon className="size-5" />}</span>
            <p className="text-sm font-medium">{state.problem.problem === "folder" ? t("The folder is not there") : t("The terminal did not open")}</p>
            <p className="max-w-xs text-xs text-pretty break-words text-muted-foreground">{problemText(state.problem)}</p>
            <Button size="sm" variant="outline" className="mt-3" onClick={() => void add()}>
              <RotateCcwIcon /> {t("Try again")}
            </Button>
          </div>
        ) : null}
      </div>
      {live !== null && live.exit !== null ? (
        <div role="status" className="flex h-11 shrink-0 animate-fade-in items-center gap-2 border-t border-border/70 ps-4 pe-2 text-xs text-muted-foreground dark:border-white/8">
          <span className="min-w-0 flex-1 truncate">{live.exit === 0 ? t("The shell ended.") : t("The shell ended with code {code}.", { code: String(live.exit) })}</span>
          <Button size="xs" variant="ghost-muted" onClick={() => closeTerminal(room, live.id)}>
            {t("Close")}
          </Button>
          <Button size="xs" variant="outline" disabled={state.opening} onClick={() => void add(live.id)}>
            <RotateCcwIcon /> {t("Start again")}
          </Button>
        </div>
      ) : null}
      <Dialog open={ending !== null} onOpenChange={(open) => !open && setEnding(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Close this terminal?")}</DialogTitle>
            <DialogDescription>{t("{name} is still running in it, and closing ends it.", { name: state.list.find((item) => item.id === ending)?.title ?? "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEnding(null)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (ending !== null) closeTerminal(room, ending);
                setEnding(null);
              }}
            >
              {t("End it and close")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function problemText({ problem, detail }: TerminalProblem): string {
  if (problem === "folder") return detail === "" ? t("Plural could not find out where this session works. Try again.") : t("{path} was moved, renamed or deleted. Put it back, or start a session in the new place.", { path: detail });
  if (problem === "limit") return t("That is as many terminals as Plural runs at once. Close one first.");
  if (problem === "closed") return t("The session was closed.");
  return detail;
}
