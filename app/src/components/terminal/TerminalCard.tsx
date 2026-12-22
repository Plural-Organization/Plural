// The person's own terminals beside the chat: a card over the session's backdrop, or a column when pinned. Only the
// host has it, and nothing of it reaches the room: what the agent should see is quoted into a message by hand.
import { ArrowUpIcon, FolderXIcon, GlobeIcon, LockIcon, MaximizeIcon, MinimizeIcon, PinIcon, PinOffIcon, PlusIcon, RotateCcwIcon, SquareTerminalIcon, TerminalIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { cardLayout, CARD_MARGIN, CARD_MIN, quotable, type Server } from "~/lib/terminalText";
import { cn } from "~/lib/utils";
import { closeTerminal, forgetProblem, openTerminal, pickTerminal, showTerminals, useTerminals, type TerminalProblem } from "~/session/terminals";
import { useDark } from "~/state/appearance";
import { useShortcutKeys } from "~/state/shortcuts";
import { ResizeHandle, useStoredWidth } from "../ResizeHandle";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Tip } from "../ui/tip";
import { fontsReady, hideOthers, keepScreen, Screen, screenOf, type Selection } from "./screen";

const PINNED = "plural.desktop.terminal.pinned";
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const SLIDE_MS = 320;

interface TerminalCardProps {
  room: string;
  /** The session is on screen: what is not on screen draws nothing. */
  active: boolean;
  /** Puts text into the message being written; null when there is no writing now. */
  onQuote: ((text: string) => void) | null;
  onPreview: (server: Server) => void;
}

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Gives the chat its new width at once, and lets it glide there: moving what is already laid out is smooth
 * however long the conversation is, laying it out anew on every frame is not.
 */
function makeRoom(session: HTMLElement, beside: number, glide: boolean): void {
  const before = Number.parseFloat(session.style.paddingInlineEnd) || 0;
  if (before === beside) return;
  session.style.paddingInlineEnd = beside === 0 ? "" : `${beside}px`;
  session.style.setProperty("--terminal", `${beside}px`);
  if (!glide || still()) return;
  const timing = { duration: SLIDE_MS, easing: EASE };
  const shift = beside - before;
  for (const part of session.children) {
    if (!(part instanceof HTMLElement) || part.dataset["terminal"] !== undefined || getComputedStyle(part).position === "absolute") continue;
    if (part.tagName === "HEADER") part.lastElementChild?.animate([{ transform: `translateX(${shift}px)` }, { transform: "none" }], timing);
    else part.animate([{ transform: `translateX(${shift / 2}px)` }, { transform: "none" }], timing);
  }
}

/** The card, there until it has slid away. */
export default function TerminalCard(props: TerminalCardProps) {
  const { shown } = useTerminals(props.room);
  const [present, setPresent] = useState(shown);
  if (shown && !present) setPresent(true);
  return present ? <Card {...props} leaving={!shown} onGone={() => setPresent(false)} /> : null;
}

const AWAY = { transform: "translateX(calc(100% + 24px))", opacity: 0.4 };
const HERE = { transform: "none", opacity: 1 };

function Card({ room, active, onQuote, onPreview, leaving, onGone }: TerminalCardProps & { leaving: boolean; onGone: () => void }) {
  const state = useTerminals(room);
  const dark = useDark();
  const shortcut = useShortcutKeys();
  const card = useRef<HTMLElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useStoredWidth("plural.desktop.terminal.width", 600, CARD_MIN, 1200);
  const [pinned, setPinned] = useState(() => localStorage.getItem(PINNED) === "1");
  const [full, setFull] = useState(false);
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

  // The card and the chat share the session's width. Set here and not in the state of the session, which would
  // draw the whole conversation again for every pixel the window or the edge is dragged.
  const wanted = useRef({ width, pinned, full });
  wanted.current = { width, pinned, full };
  const arrange = useCallback((glide: boolean) => {
    const element = card.current;
    const session = element?.parentElement;
    if (!element || !session || session.clientWidth === 0) return;
    const now = wanted.current;
    const layout = cardLayout(session.clientWidth, now.width);
    // Over the chat its words would show through.
    element.toggleAttribute("data-over", now.full || !layout.beside);
    element.style.width = now.full ? "" : `${layout.width}px`;
    makeRoom(session, now.full || !layout.beside ? 0 : layout.width + (now.pinned ? 0 : CARD_MARGIN * 2), glide);
  }, []);
  useLayoutEffect(() => {
    if (!leaving) arrange(false);
  }, [width, pinned, full]);
  // Slides in and out; shown again half way out, it comes back.
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const element = card.current;
    const session = element?.parentElement;
    if (!element || !session) return;
    const timing = { duration: still() ? 0 : SLIDE_MS, easing: EASE, fill: "both" as const };
    if (!leaving) {
      // Laid out above in this same frame, so the chat glides from where it was.
      makeRoom(session, 0, false);
      arrange(true);
      const slide = element.animate([AWAY, HERE], timing);
      const observer = new ResizeObserver(() => arrange(false));
      observer.observe(session);
      return () => {
        slide.cancel();
        observer.disconnect();
      };
    }
    // What had the keys gives them back to the message: left to the page, a "y" would answer a request.
    if (element.contains(document.activeElement)) session.querySelector<HTMLTextAreaElement>('textarea[role="combobox"]')?.focus();
    makeRoom(session, 0, true);
    const slide = element.animate([HERE, AWAY], timing);
    slide.onfinish = () => gone.current();
    return () => slide.cancel();
  }, [leaving, arrange]);
  useEffect(() => {
    const session = card.current?.parentElement;
    return () => {
      if (session) makeRoom(session, 0, false);
    };
  }, []);

  const shown = active && awake && ready && !leaving;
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

  // A card with nothing in it opens the first one by itself.
  const first = shown && state.loaded && state.list.length === 0 && !state.opening && state.problem === null;
  useEffect(() => {
    if (first) void add();
  }, [first]);

  const close = (id: string) => {
    if (state.list.find((item) => item.id === id)?.busy) setEnding(id);
    else closeTerminal(room, id);
  };
  const pin = () => {
    setPinned(!pinned);
    try {
      localStorage.setItem(PINNED, pinned ? "0" : "1");
    } catch {
      // It still holds until the window closes.
    }
  };
  const flush = pinned && !full;
  const quoted = selection === null ? "" : quotable(selection.text);

  return (
    <aside
      ref={card}
      data-terminal
      inert={leaving || undefined}
      aria-label={t("Terminal")}
      className={cn(
        "@container/terminal no-drag absolute z-20 flex flex-col overflow-clip bg-card/95 data-over:bg-card dark:bg-[rgb(10_12_18/90%)] dark:data-over:bg-[rgb(10_12_18)]",
        flush
          ? "inset-y-0 end-0 border-s"
          : "end-3 top-3 bottom-3 rounded-2xl border border-border shadow-[0_24px_64px_-20px_rgb(0_0_0/45%)] dark:border-white/10 dark:shadow-[0_24px_72px_-16px_rgb(0_0_0/80%)]",
        full && "start-3 z-30",
      )}
    >
      {full ? null : <ResizeHandle side="right" width={width} onWidth={setWidth} className="start-0" />}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/70 ps-4 pe-2 dark:border-white/8">
        <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="truncate text-sm font-medium text-foreground">{t("Terminal")}</h2>
        <Tip label={t("Nobody else in the session sees it or can ask for it, and the agent does not read it.")}>
          <span className="flex h-5 shrink-0 items-center gap-1 rounded-md bg-foreground/8 px-1.5 text-2xs font-medium text-muted-foreground">
            <LockIcon className="size-3" /> {t("only you")}
          </span>
        </Tip>
        <span className="grow" />
        <Tip label={pinned ? t("Float over the session") : t("Pin as a column")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={pinned ? t("Float over the session") : t("Pin as a column")} aria-pressed={pinned} className={cn(full && "hidden")} onClick={pin}>
            {pinned ? <PinOffIcon /> : <PinIcon />}
          </Button>
        </Tip>
        <Tip label={full ? t("Back to half the screen") : t("Full screen")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={full ? t("Back to half the screen") : t("Full screen")} aria-pressed={full} onClick={() => setFull(!full)}>
            {full ? <MinimizeIcon /> : <MaximizeIcon />}
          </Button>
        </Tip>
        <Tip label={t("Hide")} keys={shortcut("terminal")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Hide")} onClick={() => showTerminals(room, false)}>
            <XIcon />
          </Button>
        </Tip>
      </header>
      <div className="flex h-10 shrink-0 items-center gap-1 px-2.5">
        <div role="tablist" aria-label={t("Terminals")} className="scrollbar-none flex min-w-0 items-center gap-1 overflow-x-auto">
          {state.list.map((item) => {
            const picked = item.id === state.active;
            return (
              <div key={item.id} className={cn("group/tab relative flex h-7 max-w-44 shrink-0 items-center rounded-lg text-xs transition-colors duration-150", picked ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={picked}
                  onClick={() => (picked ? current.current?.focus() : pickTerminal(room, item.id))}
                  onAuxClick={(event) => event.button === 1 && close(item.id)}
                  className="flex h-full min-w-0 items-center gap-1.5 rounded-lg ps-2.5 pe-7 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {item.busy ? <span className="size-1.5 shrink-0 rounded-full bg-success" aria-label={t("running")} /> : null}
                  <span className={cn("truncate", item.exit !== null && "line-through opacity-60")}>{item.title}</span>
                </button>
                <button
                  type="button"
                  aria-label={t("Close {name}", { name: item.title })}
                  onClick={() => close(item.id)}
                  className={cn("absolute end-1 flex size-5 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/tab:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", picked && "opacity-70")}
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            );
          })}
        </div>
        <Tip label={t("New terminal")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("New terminal")} disabled={state.opening} onClick={() => void add()}>
            <PlusIcon />
          </Button>
        </Tip>
        <span className="grow" />
        {server !== null ? (
          <Tip label={t("Everyone in the session sees the page")}>
            <Button size="xs" variant="ghost-muted" className="animate-fade-in bg-primary/15 text-foreground" onClick={() => onPreview(server)}>
              <GlobeIcon /> <span className="hidden tabular-nums @md/terminal:inline">localhost:{server.port}</span> {t("Show in the preview")}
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
    </aside>
  );
}

function problemText({ problem, detail }: TerminalProblem): string {
  if (problem === "folder") return detail === "" ? t("Plural could not find out where this session works. Try again.") : t("{path} was moved, renamed or deleted. Put it back, or start a session in the new place.", { path: detail });
  if (problem === "limit") return t("That is as many terminals as Plural runs at once. Close one first.");
  if (problem === "closed") return t("The session was closed.");
  return detail;
}
