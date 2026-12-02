// The agent and the people in the room, above the composer: a question the agent stopped to ask,
// and a task the room's agent handed to the agent this person lends.
import { t } from "~/i18n";
import { answerQuestion, participantName, questionAnswer, type Command, type DelegationView, type QuestionView, type SessionState } from "@plural/client";
import { CheckIcon, CircleHelpIcon, FolderIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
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
  const root = useRef<HTMLDivElement>(null);
  const item = items[step]!;
  const answers = items.map((entry, index) => questionAnswer(entry, picked[index] ?? [], typed[index] ?? ""));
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

  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      const number = Number(event.key);
      if (number >= 1 && number <= item.options.length) {
        event.preventDefault();
        choose(item.options[number - 1]!.label);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="spacious" className={cn(ACCENT, "ask-banner")}>
      <div ref={root} className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-sm">
          <CircleHelpIcon className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate">
            {t("The agent asks {who}", { who: forMe ? t("you") : participantName(state, question.asked_of) })}
          </span>
          {items.length > 1 ? (
            <div className="flex items-center gap-1" role="tablist" aria-label="Questions">
              {items.map((entry, index) => (
                <button
                  key={index}
                  type="button"
                  role="tab"
                  aria-selected={index === step}
                  onClick={() => setStep(index)}
                  className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-2xs transition", index === step ? "bg-foreground text-background" : "bg-foreground/[0.07] text-muted-foreground hover:text-foreground")}
                >
                  {answers[index] ? <CheckIcon className="size-3" /> : null}
                  {entry.header || `Q${index + 1}`}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div key={step} className="ask-step flex flex-col gap-2">
          <p className="text-[15px] leading-snug font-medium text-foreground">
            {item.header && items.length === 1 ? <span className="me-2 rounded-full bg-foreground/[0.07] px-2 py-0.5 align-middle text-2xs font-normal text-muted-foreground">{item.header}</span> : null}
            {item.question}
          </p>
          <div className="grid grid-cols-1 gap-1.5 @md:grid-cols-2" role={item.multi_select ? "group" : "radiogroup"}>
            {item.options.map((option, index) => {
              const on = (picked[step] ?? []).includes(option.label);
              return (
                <button
                  key={option.label}
                  type="button"
                  role={item.multi_select ? "checkbox" : "radio"}
                  aria-checked={on}
                  onClick={() => choose(option.label)}
                  className={cn(
                    "group flex min-w-0 items-start gap-2.5 rounded-xl px-3 py-2 text-left ring-1 transition-[background-color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.98]",
                    on ? "bg-primary/14 ring-primary/70" : "bg-background/70 ring-foreground/10 hover:ring-foreground/25",
                  )}
                >
                  <Kbd className={cn("mt-0.5 shrink-0", on && "bg-primary text-primary-foreground")}>{index + 1}</Kbd>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{option.label}</span>
                    {option.description ? <span className="line-clamp-2 text-2xs text-muted-foreground">{option.description}</span> : null}
                  </span>
                </button>
              );
            })}
          </div>
          <input
            value={typed[step] ?? ""}
            onChange={(event) => setTyped((current) => current.map((text, at) => (at === step ? event.target.value : text)))}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (last) submit();
                else setStep(step + 1);
              }
            }}
            placeholder={t("Or write your own answer")}
            aria-label={`Your own answer to: ${item.question}`}
            className="h-8 rounded-lg bg-background/70 px-3 text-sm ring-1 ring-foreground/10 outline-none placeholder:text-placeholder focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-2xs text-muted-foreground">{item.multi_select ? t("Pick any that fit · the agent waits") : t("Pick one · the agent waits")}</span>
          <Button size="xs" variant="ghost-muted" className="ms-auto" onClick={() => send(answerQuestion(question.id, null))}>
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
  const host = Object.values(state.participants).find((person) => person.role === "host")?.name ?? "The host";
  const working = task.status === "working" && run !== null;
  const place = folder ? folder.split("/").pop() : null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="spacious" className={cn(ACCENT, "ask-banner")}>
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2.5">
            {working ? <Critter name={agent} mood="working" size={26} /> : <Avatar name={host} className="size-6" />}
            <p className="min-w-0 flex-1 truncate text-sm">
              {working ? (
                <>
                  Your <b className="font-medium">{agent}</b> is on it
                </>
              ) : (
                <>
                  <b className="font-medium">{host}</b>'s agent asks your {agent} for a hand
                </>
              )}
            </p>
            {place ? (
              <span className="inline-flex max-w-40 shrink-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-2 py-0.5 text-2xs text-muted-foreground" title={folder ?? ""}>
                <FolderIcon className="size-3" />
                <span className="truncate">{place}</span>
              </span>
            ) : null}
          </div>
          <button type="button" onClick={() => setMore((value) => !value)} className={cn("text-left text-[13px] leading-relaxed text-foreground/85", !more && "line-clamp-2")} title={more ? "Show less" : "Show all"}>
            {task.task}
          </button>
          {working ? (
            <div className="flex items-end gap-3">
              <ol className="flex min-w-0 flex-1 flex-col gap-0.5 font-mono text-2xs">
                {(run.lines.length > 0 ? run.lines.slice(-3) : ["starting its session"]).map((line, index, list) => (
                  <li key={`${run.lines.length}-${index}`} className={cn("truncate", index === list.length - 1 ? "activity-dots text-foreground/80" : "text-muted-foreground")}>
                    {line}
                  </li>
                ))}
              </ol>
              <Button size="xs" variant="ghost-muted" onClick={onStop}>
                <SquareIcon /> {t("Stop")}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="text-2xs text-muted-foreground">{folder ? "Runs here, on your computer" : "Lend a folder to take it"}</span>
              <Button size="xs" variant="ghost-muted" className="ms-auto" onClick={onDecline}>
                {t("Turn down")}
              </Button>
              <Button size="xs" onClick={onTake}>
                {t("Take it")}
              </Button>
            </div>
          )}
          {run?.error ? <p className="text-xs text-destructive-foreground">{run.error}</p> : null}
        </div>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
