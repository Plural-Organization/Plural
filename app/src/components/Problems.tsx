// The app's problems, stacked at the bottom right, newest last. Each goes by itself after a while,
// unless the pointer or focus is on it or it lasts until it is over (a lost connection).
import { AlertTriangleIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { track } from "~/lib/analytics";
import { openReport } from "~/state/bugReport";
import { dismiss, useProblems, type Problem } from "~/state/problems";

const SHOWN_MS = 8_000;

function Item({ problem }: { problem: Problem }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (problem.sticky || held) return;
    const gone = setTimeout(() => dismiss(problem.id), SHOWN_MS);
    return () => clearTimeout(gone);
  }, [problem, held]);
  return (
    <div
      role="alert"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="toast-in pointer-events-auto flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-error-surface px-3.5 py-2.5 text-sm text-destructive-foreground shadow-lg backdrop-blur"
    >
      <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="break-words whitespace-pre-wrap">{heard(problem.text)}</p>
        <button
          type="button"
          className="mt-1 text-xs font-medium underline decoration-current/40 underline-offset-2 opacity-80 hover:opacity-100 phone:py-1.5"
          onClick={() => {
            openReport(problem.text);
            dismiss(problem.id);
          }}
        >
          {t("Report")}
        </button>
      </div>
      <button type="button" aria-label={t("Close")} className="-me-1 flex size-6 shrink-0 items-center justify-center rounded-md opacity-70 hover:opacity-100 phone:size-9 phone:-my-1.5" onClick={() => dismiss(problem.id)}>
        <XIcon className="size-4" />
      </button>
    </div>
  );
}

export function Problems() {
  const problems = useProblems();
  // Each is counted once, by its kind alone; the same one told again keeps its id.
  const counted = useRef(0);
  useEffect(() => {
    for (const { id, key } of problems) if (id > counted.current) track("app_problem", { kind: key === "hub" ? "hub" : "other" });
    counted.current = Math.max(counted.current, ...problems.map((problem) => problem.id));
  }, [problems]);
  if (problems.length === 0) return null;
  return (
    // Above the composer on a phone, where the bottom of the screen is the prompt.
    <section aria-label={t("Problems")} className="pointer-events-none fixed end-4 bottom-4 z-[70] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 phone:end-3 phone:bottom-[calc(env(safe-area-inset-bottom)+6rem)] phone:w-[calc(100vw-1.5rem)]">
      {problems.map((problem) => (
        <Item key={problem.id} problem={problem} />
      ))}
    </section>
  );
}
