// A prompt to any session without opening it: type, pick the session (the most recent first), Enter.
import { ArrowUpIcon, CheckIcon, CornerDownLeftIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { sendPrompt, useMission, type Card } from "~/state/mission";
import { Avatar } from "./chat/Timeline";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { Spinner } from "./ui/spinner";
import "./mission.css";
import { track } from "~/lib/analytics";

const DOT: Record<Card["status"], string> = {
  approval: "bg-warning",
  question: "bg-info",
  join: "bg-warning",
  running: "bg-success",
  connecting: "bg-muted-foreground/50",
  idle: "bg-muted-foreground/40",
  offline: "bg-transparent ring-1 ring-inset ring-muted-foreground/50",
};

const STATUS_LABEL: Record<Card["status"], string> = {
  approval: "Needs your approval",
  question: "Has a question",
  join: "Someone wants to join",
  running: "Running",
  connecting: "Connecting",
  idle: "Idle",
  offline: "Offline",
};

export function QuickPrompt({ open, preferred, onClose, onOpen }: { open: boolean; preferred: string | null; onClose: () => void; onOpen: (card: Card) => void }) {
  const cards = useMission();
  const sessions = useMemo(() => [...cards].sort((a, b) => b.lastActivity - a.lastActivity), [cards]);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<Card | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // Focus goes back where it was when the prompt closes.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (before?.isConnected) requestAnimationFrame(() => before.focus({ preventScroll: true }));
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    // Opens on the session in view, or the one used last.
    setPicked((current) => (preferred && cards.some((card) => card.room === preferred) ? preferred : current && cards.some((card) => card.room === current) ? current : (sessions[0]?.room ?? null)));
    requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  useEffect(() => {
    if (sent === null) return;
    const timer = setTimeout(() => setSent(null), 4000);
    return () => clearTimeout(timer);
  }, [sent]);

  const target = sessions.find((card) => card.room === picked) ?? null;
  const usable = (card: Card) => card.status !== "offline" && card.status !== "connecting";

  const move = (step: number) => {
    if (sessions.length === 0) return;
    const index = sessions.findIndex((card) => card.room === picked);
    const next = sessions[(index + step + sessions.length) % sessions.length];
    if (next) setPicked(next.room);
  };

  const submit = async () => {
    const prompt = text.trim();
    if (!prompt || target === null || busy) return;
    if (!usable(target)) {
      setProblem(t("That session is not connected right now."));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await sendPrompt(target.room, prompt);
      track("quick_prompt_used");
      setText("");
      setSent(target);
      onClose();
    } catch (error) {
      // The text stays in the box for another try; the host's reason says what went wrong.
      const reason = error instanceof Error ? error.message.trim() : "";
      setProblem(reason ? t("Could not send: {reason}", { reason }) : t("Could not send. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <>
      {open ? (
        <div className="overlay fixed inset-0 z-50 flex items-start justify-center px-4 pt-[14vh]">
          <div className="quick-scrim absolute inset-0 bg-black/45 backdrop-blur-[2px]" onClick={onClose} />
          <div
            ref={panel}
            role="dialog"
            aria-modal
            aria-label={t("Quick prompt")}
            className="quick-panel relative flex max-h-[72vh] w-full max-w-[34rem] flex-col overflow-hidden rounded-2xl bg-popover ring-1 ring-foreground/12 shadow-[inset_0_1px_0_rgb(255_255_255/6%),0_30px_80px_-24px_rgb(0_0_0/70%)]"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              } else if (event.key === "Tab") {
                // Tab stays inside the prompt while it is open.
                const stops = [...(panel.current?.querySelectorAll<HTMLElement>("textarea, button:not(:disabled)") ?? [])];
                const first = stops[0];
                const last = stops.at(-1);
                if (first === undefined || last === undefined) return;
                if (event.shiftKey && (document.activeElement === first || !panel.current?.contains(document.activeElement))) {
                  event.preventDefault();
                  last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first.focus();
                }
              } else if (event.key === "ArrowDown" && (event.altKey || text === "" || event.metaKey)) {
                event.preventDefault();
                move(1);
              } else if (event.key === "ArrowUp" && (event.altKey || text === "" || event.metaKey)) {
                event.preventDefault();
                move(-1);
              }
            }}
          >
            <div className="flex items-start gap-2 p-3">
              <textarea
                ref={input}
                value={text}
                rows={Math.min(6, Math.max(2, text.split("\n").length))}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
                aria-label={target ? t("Prompt for {session}", { session: target.title }) : t("Prompt")}
                placeholder={target ? t("Prompt for this session…") : t("Type a prompt…")}
                className="min-h-12 min-w-0 flex-1 resize-none bg-transparent px-1 py-1 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground"
              />
              <Button size="icon-sm" className="mt-0.5 rounded-full" disabled={!text.trim() || target === null || busy} aria-label={t("Send")} onClick={() => void submit()}>
                {busy ? <Spinner size="xs" /> : <ArrowUpIcon />}
              </Button>
            </div>
            {problem ? (
              <p role="alert" className="px-4 pb-2 text-xs text-destructive-foreground">
                {problem}
              </p>
            ) : null}
            <div className="min-h-0 overflow-y-auto border-t border-foreground/8 p-1.5">
              <p className="px-2.5 pt-1 pb-1.5 text-2xs font-medium text-muted-foreground">{t("Send to")}</p>
              {sessions.length === 0 ? (
                <p className="px-2.5 pb-2 text-xs text-muted-foreground">{t("No sessions running. Open a project to start one.")}</p>
              ) : (
                <div role="listbox" aria-label={t("Sessions")} className="flex flex-col gap-px">
                  {sessions.map((card) => (
                    <button
                      key={card.room}
                      type="button"
                      role="option"
                      aria-selected={card.room === picked}
                      onClick={() => {
                        setPicked(card.room);
                        input.current?.focus();
                      }}
                      onDoubleClick={() => {
                        onClose();
                        onOpen(card);
                      }}
                      className={cn(
                        "flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-150",
                        card.room === picked ? "bg-accent" : "hover:bg-accent/50",
                        !usable(card) && "opacity-55",
                      )}
                    >
                      <Avatar name={card.kind === "joined" ? card.place || card.room : card.room} className="size-5" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{card.title}</span>
                        <span className="block truncate text-2xs text-muted-foreground">{card.kind === "hosted" ? card.place : card.place ? t("Hosted by {name}", { name: card.place }) : t("Joined session")}</span>
                      </span>
                      <span role="img" aria-label={t(STATUS_LABEL[card.status])} title={t(STATUS_LABEL[card.status])} className={cn("size-1.5 shrink-0 rounded-full", DOT[card.status])} />
                      {card.room === picked ? <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <span className="size-3.5 shrink-0" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 border-t border-foreground/8 px-3.5 py-2 text-2xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> {t("Pick a session")}
              </span>
              <span className="flex items-center gap-1">
                <Kbd>
                  <CornerDownLeftIcon />
                </Kbd>{" "}
                {t("Send")}
              </span>
              <span className="ms-auto flex items-center gap-1">
                <Kbd>esc</Kbd> {t("Close")}
              </span>
            </div>
          </div>
        </div>
      ) : null}
      {sent !== null && !open ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
        <div className="quick-panel pointer-events-auto flex items-center gap-3 rounded-full bg-popover py-1.5 ps-4 pe-1.5 text-xs ring-1 ring-foreground/12 shadow-[0_16px_40px_-16px_rgb(0_0_0/70%)]">
          <CheckIcon className="size-3.5 text-success" />
          <span className="max-w-[40ch] truncate">{t("Sent to {session}", { session: sent.title })}</span>
          <Button
            size="xs"
            variant="ghost"
            className="rounded-full"
            onClick={() => {
              onOpen(sent);
              setSent(null);
            }}
          >
            {t("Open")}
          </Button>
        </div>
        </div>
      ) : null}
    </>,
    document.body,
  );
}
