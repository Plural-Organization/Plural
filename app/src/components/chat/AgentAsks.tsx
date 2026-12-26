// The agent and the people in the room, above the composer: a question the agent stopped to ask,
// and a task the room's agent handed to the agent this person lends.
import { t, tx } from "~/i18n";
import { heard } from "~/i18n/heard";
import { answerQuestion, participantName, questionAnswer, type Command, type DelegationView, type QuestionView, type SessionState } from "@plural/client";
import { CheckIcon, CircleHelpIcon, FolderIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { bareKey } from "~/session/useRequestKeys";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Critter } from "../details/Crew";
import { ComposerBanner } from "./ComposerBanner";
import { Avatar } from "./Timeline";

// The agent asking, in the accent: calmer than an approval's warning amber.
const ACCENT = "[--chat-composer-attached-outline:color-mix(in_srgb,var(--primary)_38%,transparent)] [--chat-composer-attached-tint:color-mix(in_srgb,var(--primary)_9%,transparent)]";

/** One question at a time, like Claude Code: pick with 1-4 or the mouse, or write your own. */
export function QuestionBanner({ question, state, meId, send }: { question: QuestionView; state: SessionState; meId: string | null; send: (command: Command) => void }) {
  const items = question.items;
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<string[][]>(() => items.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => items.map(() => ""));
  const [skipped, setSkipped] = useState<boolean[]>(() => items.map(() => false));
  const root = useRef<HTMLDivElement>(null);
  const item = items[step]!;
  const own = items.map((entry, index) => questionAnswer(entry, picked[index] ?? [], typed[index] ?? ""));
  const withSkips = (skips: boolean[]) => own.map((answer, index) => answer || (skips[index] ? t("No answer: decide yourself") : ""));
  const answers = withSkips(skipped);
  const done = answers.every(Boolean);
  const last = step === items.length - 1;
  const forMe = question.asked_of === meId;

  const choose = (label: string) => {
    setPicked((current) =>
      current.map((chosen, at) => (at !== step ? chosen : item.multi_select ? (chosen.includes(label) ? chosen.filter((entry) => entry !== label) : [...chosen, label]) : [label])),
    );
    // A single choice moves on by itself; several wait for Enter.
    if (!item.multi_select && !last) setStep(step + 1);
  };
  const submit = () => {
    if (done) send(answerQuestion(question.id, answers));
    else setStep(answers.findIndex((answer) => !answer));
  };
  // Skips the question on screen alone: what was answered before it is sent with the rest.
  const skip = () => {
    const skips = skipped.map((was, at) => was || at === step);
    const next = withSkips(skips).map((answer, at) => (at === step ? "-" : answer)).findIndex((answer) => !answer);
    if (next !== -1) {
      setSkipped(skips);
      setPicked((current) => current.map((chosen, at) => (at === step ? [] : chosen)));
      setTyped((current) => current.map((text, at) => (at === step ? "" : text)));
      setStep(next);
      return;
    }
    const said = own.map((answer, at) => (at === step ? "" : answer));
    send(answerQuestion(question.id, said.some(Boolean) ? said.map((answer) => answer || t("No answer: decide yourself")) : null));
  };

  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (!bareKey(event, element)) return;
      const number = Number(event.key);
      if (number >= 1 && number <= item.options.length) {
        event.preventDefault();
        choose(item.options[number - 1]!.label);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const mine = picked[step] ?? [];
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="spacious" className="ask-banner">
        <div ref={root} className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <CircleHelpIcon className="size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate">{t("The agent asks {who}", { who: forMe ? t("you") : participantName(state, question.asked_of) })}</span>
            {items.length > 1 ? (
              <div className="flex shrink-0 items-center gap-0.5" role="tablist" aria-label={t("Questions")}>
                {items.map((entry, index) => (
                  <button
                    key={index}
                    type="button"
                    role="tab"
                    aria-selected={index === step}
                    onClick={() => setStep(index)}
                    className={cn("inline-flex h-6 max-w-32 items-center gap-1 rounded-md px-2 transition-colors", index === step ? "bg-foreground/[0.08] text-foreground" : "hover:text-foreground")}
                  >
                    {own[index] ? <CheckIcon className="size-3 shrink-0 text-primary" /> : null}
                    <span className="truncate">{entry.header || `${index + 1}`}</span>
                  </button>
                ))}
              </div>
            ) : item.header ? (
              <span className="shrink-0">{item.header}</span>
            ) : null}
          </div>

          <div key={step} className="ask-step flex min-h-0 flex-col gap-2.5">
            <p id={`${question.id}-${step}`} className="text-sm leading-relaxed font-medium text-pretty text-foreground">
              {item.question}
            </p>
            {/* A long list scrolls here, so the card never covers the conversation. */}
            <div
              className="-mx-1.5 flex max-h-[min(18rem,32dvh)] flex-col gap-px overflow-y-auto overscroll-contain"
              role={item.multi_select ? "group" : "radiogroup"}
              aria-labelledby={`${question.id}-${step}`}
            >
              {item.options.map((option, index) => {
                const on = mine.includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    role={item.multi_select ? "checkbox" : "radio"}
                    aria-checked={on}
                    onClick={() => choose(option.label)}
                    className={cn(
                      "flex w-full min-w-0 items-start gap-3 rounded-lg px-1.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                      on ? "bg-primary/[0.09]" : "hover:bg-foreground/[0.04]",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors",
                        item.multi_select ? "rounded-[5px]" : "rounded-full",
                        on ? "border-primary bg-primary text-primary-foreground" : "border-foreground/30",
                      )}
                    >
                      {on ? item.multi_select ? <CheckIcon className="size-3" /> : <span className="size-1.5 rounded-full bg-primary-foreground" /> : null}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-sm leading-snug break-words text-foreground">{option.label}</span>
                      {option.description ? <span className="text-xs leading-relaxed break-words text-muted-foreground">{option.description}</span> : null}
                    </span>
                    {index < 9 ? <Kbd className="shrink-0">{index + 1}</Kbd> : null}
                  </button>
                );
              })}
            </div>
            <input
              value={typed[step] ?? ""}
              onChange={(event) => setTyped((current) => current.map((text, at) => (at === step ? event.target.value : text)))}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (last) submit();
                  else setStep(step + 1);
                }
              }}
              placeholder={t("Or write your own answer")}
              aria-label={`${t("Or write your own answer")}: ${item.question}`}
              className="h-8 rounded-lg border border-foreground/10 bg-transparent px-2.5 text-sm outline-none placeholder:text-placeholder focus-visible:border-ring"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{item.multi_select ? t("Pick any that fit · the agent waits") : t("Pick one · the agent waits")}</span>
            <div className="ms-auto flex items-center gap-1.5">
              <Button size="xs" variant="ghost-muted" onClick={skip}>
                {t("Skip")}
              </Button>
              {!last ? (
                <Button size="xs" variant="outline" onClick={() => setStep(step + 1)}>
                  {t("Next")}
                </Button>
              ) : null}
              <Button size="xs" disabled={!done} onClick={submit}>
                {items.length > 1 ? t("Send {count} answers", { count: items.length }) : t("Send answer")}
              </Button>
            </div>
          </div>
        </div>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

export interface TaskRun {
  lines: string[];
  error: string | null;
}

/** A task the room's agent handed to this person's lent agent: one glass card, the task in plain
 * text, and Take it. While it runs, the last steps scroll by under a working critter. */
export function TaskBanner({
  task,
  state,
  folder,
  agent,
  run,
  onTake,
  onDecline,
  onStop,
}: {
  task: DelegationView;
  state: SessionState;
  folder: string | null;
  agent: string;
  run: TaskRun | null;
  onTake: () => void;
  onDecline: () => void;
  onStop: () => void;
}) {
  const [more, setMore] = useState(false);
  const host = Object.values(state.participants).find((person) => person.role === "host")?.name ?? t("The host");
  const working = task.status === "working" && run !== null;
  const question = task.kind === "question";
  const place = folder ? folder.split("/").pop() : null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="spacious" className={cn(ACCENT, "ask-banner")}>
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2.5">
            {working ? <Critter name={agent} mood="working" size={26} /> : <Avatar name={host} className="size-6" />}
            <p className="min-w-0 flex-1 truncate text-sm">
              {working
                ? tx("Your {agent} is on it", { agent: <b className="font-medium">{agent}</b> })
                : question
                  ? tx("{host}'s agent asks your {agent} a question", { host: <b className="font-medium">{host}</b>, agent })
                  : tx("{host}'s agent asks your {agent} for a hand", { host: <b className="font-medium">{host}</b>, agent })}
            </p>
            {place ? (
              <span className="inline-flex max-w-40 shrink-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-2 py-0.5 text-2xs text-muted-foreground" title={folder ?? ""}>
                <FolderIcon className="size-3" />
                <span className="truncate">{place}</span>
              </span>
            ) : null}
          </div>
          <button type="button" onClick={() => setMore((value) => !value)} className={cn("text-left text-[13px] leading-relaxed text-foreground/85", !more && "line-clamp-2")} title={more ? t("Show less") : t("Show all")}>
            {task.task}
          </button>
          {working ? (
            <div className="flex items-end gap-3">
              <ol className="flex min-w-0 flex-1 flex-col gap-0.5 font-mono text-2xs">
                {(run.lines.length > 0 ? run.lines.slice(-3) : [t("starting its session")]).map((line, index, list) => (
                  <li key={`${run.lines.length}-${index}`} className={cn("truncate", index === list.length - 1 ? "activity-dots text-foreground/80" : "text-muted-foreground")}>
                    {heard(line)}
                  </li>
                ))}
              </ol>
              <Button size="xs" variant="ghost-muted" onClick={onStop}>
                <SquareIcon /> {t("Stop")}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="text-2xs text-muted-foreground">{!folder ? t("Lend a folder to take it") : question ? t("Your agent only reads here, and changes nothing") : t("Runs here, on your computer")}</span>
              <Button size="xs" variant="ghost-muted" className="ms-auto" onClick={onDecline}>
                {t("Turn down")}
              </Button>
              <Button size="xs" onClick={onTake}>
                {question ? t("Answer") : t("Take it")}
              </Button>
            </div>
          )}
          {run?.error ? <p className="text-xs text-destructive-foreground">{heard(run.error)}</p> : null}
        </div>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
