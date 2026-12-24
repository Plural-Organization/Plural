// "Prepare the task": the person's own agent reads their clone and turns a line into a text others can work from.
// It runs in a session of its own that only reads, stays on this computer, and is deleted when this closes.
import type { JoinLink } from "@plural/client";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { answersPrompt, joined, preparePrompt, readPrepared, type Asked, type PreparedTask, type PrepareQuestion } from "~/lib/prepareTask";
import { repoName } from "~/lib/tasks";
import { cn } from "~/lib/utils";
import { runIn } from "~/state/inboxRun";
import { Button } from "../../ui/button";
import { DialogFooter, DialogPanel } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { taskProblem, Words } from "./parts";

export interface PrepareHost {
  /** A session for reading only, in the person's clone. */
  start: (folder: string) => Promise<{ room: string; link: JoinLink }>;
  /** It is not needed any more. */
  end: (room: string) => Promise<void>;
}

type Step = { at: "reading" } | { at: "questions"; questions: PrepareQuestion[] } | { at: "split"; task: PreparedTask; split: PreparedTask[] } | { at: "failed"; problem: string };

export function PrepareTask({ asked, folder, host, onWritten, onSplit, onBack }: {
  asked: Asked;
  folder: string;
  host: PrepareHost;
  /** One task: its words go to the form, where they can still be changed. */
  onWritten: (task: PreparedTask) => void;
  /** Creates them, each after the one before it; rejects with what went wrong. */
  onSplit: (tasks: PreparedTask[]) => Promise<void>;
  onBack: () => void;
}) {
  const [step, setStep] = useState<Step>({ at: "reading" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const room = useRef<Promise<{ room: string; link: JoinLink }> | null>(null);
  const stop = useRef<AbortController | null>(null);

  const ask = async (text: string) => {
    const mine = new AbortController();
    stop.current = mine;
    setStep({ at: "reading" });
    try {
      room.current ??= host.start(folder);
      const { link } = await room.current;
      if (mine.signal.aborted) return;
      const said = await runIn(link, "tasks", { type: "prompt.submit", text, delivery: "now", read_only: true, client_request_id: crypto.randomUUID() }, mine.signal);
      if (mine.signal.aborted) return;
      const found = readPrepared(said, asked);
      if (found === null) setStep({ at: "failed", problem: t("The agent answered with something else than a task. Try once more, or write it yourself.") });
      else if ("questions" in found) setStep({ at: "questions", questions: found.questions });
      else if (found.split.length > 0) setStep({ at: "split", ...found });
      else onWritten(found.task);
    } catch (error) {
      if (!mine.signal.aborted) setStep({ at: "failed", problem: taskProblem(error) });
    }
  };
  useEffect(() => {
    // Not in the effect itself: a double mount in development would start two sessions.
    const timer = setTimeout(() => void ask(preparePrompt(asked)));
    return () => {
      clearTimeout(timer);
      stop.current?.abort();
      // Also one that is still starting: nobody is left to end it later.
      void room.current?.then((made) => host.end(made.room)).catch(() => undefined);
      room.current = null;
    };
  }, []);

  if (step.at === "questions") return <Questions questions={step.questions} onBack={onBack} onAnswer={(answers, more) => void ask(answersPrompt(step.questions, answers, more))} />;
  if (step.at === "split") {
    const create = async () => {
      setBusy(true);
      setProblem(null);
      try {
        await onSplit(step.split);
      } catch (error) {
        setProblem(taskProblem(error));
        setBusy(false);
      }
    };
    return <Split tasks={step.split} busy={busy} problem={problem} onOne={() => onWritten(joined(step.task, step.split))} onCreate={() => void create()} />;
  }
  return (
    <>
      <DialogPanel>
        {step.at === "failed" ? (
          <p role="alert" className="text-sm text-destructive-foreground">{step.problem}</p>
        ) : (
          <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner size="sm" /> {t("Your agent is reading {repository}. It changes nothing.", { repository: repoName(asked.repo) })}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>{t("Back")}</Button>
        {step.at === "failed" ? <Button onClick={() => void ask(preparePrompt(asked))}>{t("Try again")}</Button> : null}
      </DialogFooter>
    </>
  );
}

export function Questions({ questions, onAnswer, onBack }: { questions: readonly PrepareQuestion[]; onAnswer: (answers: string[], more: string) => void; onBack: () => void }) {
  // What the agent advises comes first and is chosen until the person says otherwise.
  const [answers, setAnswers] = useState(() => questions.map((item) => item.options[0]!));
  const [more, setMore] = useState("");
  return (
    <>
      <DialogPanel className="flex flex-col gap-5">
        <p className="text-sm text-muted-foreground">{t("Your agent has read the code. This is yours to decide:")}</p>
        {questions.map((item, at) => (
          <fieldset key={at}>
            <legend className="text-sm font-medium wrap-anywhere">{item.question}</legend>
            {item.why === "" ? null : <p className="mt-0.5 text-xs text-pretty text-muted-foreground wrap-anywhere">{item.why}</p>}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {item.options.map((option) => (
                <button key={option} type="button" aria-pressed={answers[at] === option} onClick={() => setAnswers((list) => list.map((was, index) => (index === at ? option : was)))} className={cn("rounded-lg border px-3 py-1.5 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", answers[at] === option ? "border-primary bg-primary/8 text-primary" : "hover:bg-foreground/4")}>
                  {option}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
        <label className="flex flex-col gap-1.5 text-xs font-medium">
          {t("Anything to add")}
          <Input value={more} maxLength={1000} onChange={(event) => setMore(event.currentTarget.value)} />
        </label>
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onBack}>{t("Back")}</Button>
        <Button onClick={() => onAnswer(answers, more.trim())}>{t("Write the task")}</Button>
      </DialogFooter>
    </>
  );
}

export function Split({ tasks, busy, problem, onOne, onCreate }: { tasks: readonly PreparedTask[]; busy: boolean; problem: string | null; onOne: () => void; onCreate: () => void }) {
  return (
    <>
      <DialogPanel className="flex flex-col gap-4">
        <p className="text-sm">{t("This is better as {count} tasks. Each can be taken once the one before it is done.", { count: tasks.length })}</p>
        <ol className="flex flex-col gap-3">
          {tasks.map((task, at) => (
            <li key={at} className="rounded-lg border p-3">
              <p className="text-sm font-medium wrap-anywhere"><Words text={task.title} /></p>
              {task.repo === null ? null : <p className="font-mono text-2xs text-muted-foreground">{task.repo}</p>}
              <p className="mt-2 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"><Words text={task.text} /></p>
            </li>
          ))}
        </ol>
        {problem === null ? null : <p role="alert" className="text-xs text-destructive-foreground">{problem}</p>}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onOne}>{t("Keep it as one")}</Button>
        <Button disabled={busy} onClick={onCreate}>
          {busy ? <Spinner size="sm" /> : null} {t("Create {count} tasks", { count: tasks.length })}
        </Button>
      </DialogFooter>
    </>
  );
}
