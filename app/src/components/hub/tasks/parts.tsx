// What the task screens share: the mark of a state, who is named how, what a refusal means, and a choice from a list.
import { DaemonError, HubError, type TaskTrigger, type TeamTask } from "@plural/client";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "~/i18n";
import { lengthOf, shownText } from "~/lib/tasks";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { ago } from "../ChannelBlock";
import type { ChatPeople } from "../ChannelChat";
import { nameOf } from "../people";

export const once = (): string => crypto.randomUUID();

export const personName = (people: ChatPeople, account: string): string => nameOf(account, people.members, people.profiles);

/** What happened on GitHub that a task was suggested for (ADR 0061). */
export function eventText(trigger: TaskTrigger, at: string): string {
  if (trigger.kind === "check") return t("The check “{name}” failed {time}", { name: trigger.label, time: ago(at) });
  return trigger.by == null ? t("Issue {number}, {time}", { number: trigger.label, time: ago(at) }) : t("Issue {number} by {name}, {time}", { number: trigger.label, name: trigger.by, time: ago(at) });
}

/** Who added a task and how: by hand, with their agent, or from an assistant outside Plural. */
export function addedText(task: TeamTask, people: ChatPeople): string {
  if (task.trigger != null) return eventText(task.trigger, task.created_at);
  const said = { name: personName(people, task.created_by), time: ago(task.created_at) };
  if (task.via != null) return t("{name} added it from {app} {time}", { ...said, app: task.via });
  return task.written_by === "agent" ? t("{name} added it with an agent {time}", said) : t("{name} added it {time}", said);
}

/** Words a person is to read before an agent or a team gets them: a character that would not be seen stands as its code. */
export function Words({ text }: { text: string }) {
  return shownText(text).map((piece, at) =>
    piece.hidden ? (
      <mark key={at} title={t("A character that is not seen")} className="mx-px rounded bg-warning/20 px-1 font-mono text-2xs text-warning-foreground">{piece.text}</mark>
    ) : (
      <span key={at}>{piece.text}</span>
    ),
  );
}

/** A task's state as a mark: each has a shape of its own, so none is told by color alone. */
export function StateMark({ task, waiting = false, className }: { task: TeamTask; waiting?: boolean; className?: string }) {
  const blocked = (task.waits_for?.length ?? 0) > 0;
  const [label, color, inside] =
    task.state === "done" ? [t("Done"), "text-muted-foreground", <path key="i" d="m5 8.2 2.1 2.1L11 6.2" strokeWidth="1.6" />]
    : task.state === "dropped" ? [t("Dropped"), "text-muted-foreground", <path key="i" d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" />]
    : task.state === "review" ? [t("In review"), "text-info", <circle key="i" cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" />]
    : task.state === "taken" && waiting ? [t("Waiting for you"), "text-warning", <path key="i" d="M8 4.8v3.7M8 11v.1" strokeWidth="1.8" />]
    : task.state === "taken" ? [t("In progress"), "text-success", <path key="i" d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" stroke="none" />]
    : task.state === "proposed" && task.trigger?.kind === "check" ? [t("Suggested: a check failed"), "text-destructive-foreground", <path key="i" d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" />]
    : task.state === "proposed" && task.trigger?.kind === "issue" ? [t("Suggested: a new issue"), "text-success", <circle key="i" cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />]
    : task.state === "proposed" ? [t("Suggested by an agent"), "text-muted-foreground", <path key="i" d="M8 5.4v5.2M5.4 8h5.2" />]
    : blocked ? [t("Waits for another task"), "text-muted-foreground", null]
    : [t("Free to take"), "text-muted-foreground", null];
  return (
    <svg role="img" aria-label={label} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={cn("size-4 shrink-0", color, className)}>
      <title>{label}</title>
      <circle cx="8" cy="8" r="6.2" strokeDasharray={blocked && task.state === "open" ? "2.4 2.4" : undefined} />
      {inside}
    </svg>
  );
}

/** How much of a field is used, once it is nearly full; past the limit, by how much. A field that cut what was pasted would lose words silently. */
export function Room({ id, text, limit }: { id: string; text: string; limit: number }) {
  const used = lengthOf(text);
  if (used <= limit * 0.9) return null;
  const over = used - limit;
  return (
    <span id={id} role={over > 0 ? "alert" : undefined} className={cn("font-normal tabular-nums", over > 0 ? "text-destructive-foreground" : "text-muted-foreground")}>
      {over > 0 ? t("Too long by {count} {count:character|characters}", { count: over }) : t("{used} of {limit}", { used, limit })}
    </span>
  );
}

const SAID: Record<string, string> = {
  text_changed: "Somebody changed this task. Read it again first.",
  already_taken: "Somebody has already taken this task.",
  waits: "A task before this one is not done yet.",
  bad_state: "The task has changed meanwhile. Look at it again.",
  no_repository: "Say first which repository this task is about.",
  other_repository: "This folder is a clone of another repository. Choose another one.",
  not_a_repository: "This folder is not a git repository. Choose another one.",
  no_base: "The repository does not say which branch is its main one. An admin can name it in the project's settings.",
  runs_programs: "This clone's git settings run programs of their own, so Plural does not fetch in it. Choose another clone.",
  branch_gone: "The branch is not on the remote any more. It may be merged already.",
  nothing_to_read: "Nothing of this task is sent for review now.",
  no_pull_request: "This task has no pull request on GitHub yet.",
  remarks_failed: "GitHub did not take the remarks, and they are kept here. Look whether `gh` is signed in on this computer.",
  daily_limit: "That is a lot of new tasks for one day. Go on tomorrow.",
  too_many_files: "This task has as many files as it can hold.",
  attachments_unavailable: "This Plural server does not keep files.",
  channel_archived: "This channel is archived",
};

/** Why something about a task did not happen, in words a person can act on. */
export function taskProblem(error: unknown): string {
  const code = error instanceof HubError || error instanceof DaemonError ? error.code : "";
  if (code === "remote_failed") return t("Git could not reach the repository: {reason}", { reason: (error as Error).message });
  const said = SAID[code];
  return said === undefined ? t(reason(error)) : t(said);
}

export interface Option {
  id: string;
  label: string;
  icon?: ReactNode;
}

/** One choice from a list, as a button that shows what is chosen. */
export function Pick({ label, value, options, onPick, footer, placeholder }: { label: string; placeholder?: string; value: string; options: readonly Option[]; onPick: (id: string) => void; footer?: ReactNode }) {
  const chosen = options.find((option) => option.id === value);
  return (
    <Menu>
      <MenuTrigger render={<Button type="button" variant="outline" className="w-full min-w-0 justify-between font-normal phone:h-11" aria-label={`${label}: ${chosen?.label ?? ""}`} />}>
        <span className="flex min-w-0 items-center gap-2">
          {chosen?.icon}
          <span className={cn("truncate", chosen === undefined && "text-muted-foreground")}>{chosen?.label ?? placeholder}</span>
        </span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start" className="max-h-80 min-w-(--anchor-width)">
        {options.map((option) => (
          <MenuItem key={option.id} onClick={() => onPick(option.id)}>
            {option.icon}
            <span className="max-w-72 truncate">{option.label}</span>
            {option.id === value ? <CheckIcon className="ms-auto" /> : null}
          </MenuItem>
        ))}
        {footer}
      </MenuPopup>
    </Menu>
  );
}
