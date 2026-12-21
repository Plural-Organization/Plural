// What can be done with a prompt already in the timeline: edit your own and send it as a new
// version, step between its versions, or (the host) branch the session right before it or retry it.
import { ChevronLeftIcon, ChevronRightIcon, FileClockIcon, GitBranchIcon, PencilIcon, RotateCcwIcon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Spinner } from "../ui/spinner";

export type BranchAction = (promptId: string, text: string, retry: boolean) => void;

/** Where this prompt sits among its versions, and how to step to the others. */
export interface VersionStep {
  index: number;
  total: number;
  onStep: (by: -1 | 1) => void;
  /** Opening another version now. */
  busy: boolean;
}

export function PromptActions({
  promptId,
  text,
  mine,
  busy,
  locked,
  onBranch,
  onRestore,
  onEdit,
  versions,
}: {
  promptId: string;
  text: string;
  mine: boolean;
  busy: "branch" | "retry" | null;
  locked: boolean;
  onBranch: BranchAction | null;
  /** Puts the files the agent changed since back; null when it changed none, or for a guest. */
  onRestore: (() => void) | null;
  onEdit: (() => void) | null;
  versions: VersionStep | null;
}) {
  return (
    <div className={cn("-mt-0.5 -mb-2 flex items-center gap-0.5", mine ? "me-0.5 flex-row-reverse" : "ms-6.5")}>
      {versions !== null && versions.total > 1 ? <VersionSwitch {...versions} /> : null}
      <div
        className={cn(
          "flex items-center gap-0.5 opacity-0 transition-opacity duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
          busy !== null && "opacity-100",
          mine && "flex-row-reverse",
        )}
      >
        {onEdit !== null ? (
          <ActionButton label={t("Edit")} hint={t("Edit and send as a new version")} busy={false} disabled={locked} onClick={onEdit}>
            <PencilIcon />
          </ActionButton>
        ) : null}
        {onBranch !== null ? (
          <>
            <ActionButton label={t("Branch from here")} hint={t("Start a new session with everything before this prompt")} busy={busy === "branch"} disabled={locked} onClick={() => onBranch(promptId, text, false)}>
              <GitBranchIcon />
            </ActionButton>
            <ActionButton label={t("Retry from here")} hint={t("Start a new session before this prompt and send it again")} busy={busy === "retry"} disabled={locked} onClick={() => onBranch(promptId, text, true)}>
              <RotateCcwIcon />
            </ActionButton>
          </>
        ) : null}
        {onRestore !== null ? (
          <ActionButton label={t("Put files back")} hint={t("Put the files the agent changed back to how they were before this message")} busy={false} disabled={locked} onClick={onRestore}>
            <FileClockIcon />
          </ActionButton>
        ) : null}
      </div>
    </div>
  );
}

function VersionSwitch({ index, total, onStep, busy }: VersionStep) {
  const label = t("Version {current} of {total}", { current: index + 1, total });
  return (
    <div className="flex items-center text-2xs text-muted-foreground" role="group" aria-label={label}>
      <button type="button" onClick={() => onStep(-1)} disabled={index === 0 || busy} aria-label={t("Previous version")} title={t("Previous version")} className={stepClass}>
        <ChevronLeftIcon />
      </button>
      <span className="inline-flex min-w-9 items-center justify-center tabular-nums" aria-live="polite">
        {busy ? <Spinner size="xs" /> : `${index + 1} / ${total}`}
      </span>
      <button type="button" onClick={() => onStep(1)} disabled={index === total - 1 || busy} aria-label={t("Next version")} title={t("Next version")} className={stepClass}>
        <ChevronRightIcon />
      </button>
    </div>
  );
}

const stepClass =
  "inline-flex size-6 items-center justify-center rounded-md outline-none transition-[color,background-color,scale] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.94] disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5";

function ActionButton({ label, hint, busy, disabled, onClick, children }: { label: string; hint: string; busy: boolean; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={hint}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs text-muted-foreground outline-none transition-[color,background-color,scale] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] disabled:pointer-events-none disabled:opacity-60 [&_svg]:size-3"
    >
      {busy ? <Spinner size="xs" /> : children}
      {label}
    </button>
  );
}
