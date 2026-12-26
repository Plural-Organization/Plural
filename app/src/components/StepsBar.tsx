// The agent's steps above the message box: the one it is at in a line, and the whole list on a click.
import type { StepView } from "@plural/client";
import { CheckIcon, ChevronUpIcon } from "lucide-react";
import { useId, useState } from "react";
import { t } from "~/i18n";
import { progressOf } from "~/lib/steps";
import { cn } from "~/lib/utils";

const RADIUS = 6;
const ROUND = 2 * Math.PI * RADIUS;

function Ring({ done, total }: { done: number; total: number }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 -rotate-90">
      <circle cx="8" cy="8" r={RADIUS} fill="none" strokeWidth="2" className="stroke-foreground/12" />
      <circle cx="8" cy="8" r={RADIUS} fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${(ROUND * done) / total} ${ROUND}`} className={cn("stroke-primary transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none", done === 0 && "opacity-0")} />
    </svg>
  );
}

export function StepList({ steps, working }: { steps: readonly StepView[]; working: boolean }) {
  return (
    <ol className="flex flex-col">
      {steps.map((step, index) => (
        <li key={index} aria-current={step.state === "doing" ? "step" : undefined} className="flex items-start gap-2.5 px-2 py-1.5 text-xs leading-relaxed">
          <span className="flex h-[1lh] w-4 shrink-0 items-center justify-center">
            {step.state === "done" ? <CheckIcon aria-label={t("Done")} className="size-3.5 text-success-foreground" /> : <span aria-hidden className={cn("size-1.5 rounded-full", step.state === "doing" ? "bg-primary" : "bg-foreground/25", step.state === "doing" && working && "animate-pulse motion-reduce:animate-none")} />}
          </span>
          <span className={cn("min-w-0 text-pretty break-words", step.state === "doing" ? "font-medium" : "text-muted-foreground")}>{step.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** `behind` names the command the agent left running, while it waits for it to end. */
export function StepsBar({ steps, working, behind = null }: { steps: readonly StepView[]; working: boolean; behind?: string | null }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const { done, total, current } = progressOf(steps);
  return (
    <div className="mx-auto w-full max-w-(--chat-content-max-width) px-(--workspace-gutter) pb-1.5">
      <div className="min-w-0 animate-reveal rounded-xl bg-card/85 ring-1 ring-foreground/10 backdrop-blur-sm">
        {open ? (
          <div id={list} className="max-h-60 animate-reveal overflow-y-auto border-b border-foreground/8 p-1.5">
            <StepList steps={steps} working={working || behind !== null} />
          </div>
        ) : null}
        <button type="button" aria-expanded={open} aria-controls={open ? list : undefined} onClick={() => setOpen(!open)} className="flex h-9 w-full min-w-0 items-center gap-2 rounded-xl px-3 text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Ring done={done} total={total} />
          <span className="min-w-0 flex-1 truncate font-medium">{open ? t("Steps") : (current?.text ?? t("Every step is done"))}</span>
          {behind !== null ? <span title={behind} className="min-w-0 shrink-[2] animate-pulse truncate text-muted-foreground motion-reduce:animate-none">{t("Running in the background")}</span> : null}
          <span className="shrink-0 text-muted-foreground tabular-nums">{t("{done} of {total}", { done, total })}</span>
          <ChevronUpIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-200", open && "rotate-180")} />
        </button>
      </div>
    </div>
  );
}
