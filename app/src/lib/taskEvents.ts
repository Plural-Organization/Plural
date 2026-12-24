// Which events of a repository suggest tasks (ADR 0061), as the switches of a window have them and as the hub is told.
import type { TaskWatch, TaskWatchPut } from "@plural/client";

export interface Events {
  checks: boolean;
  issues: boolean;
  /** Only issues with this label; empty: every new one. */
  label: string;
}

/** "acme/shop" of a repository on GitHub, or null for one elsewhere. */
export const githubName = (repo: string): string | null => /^github\.com\/([^/]+\/[^/]+)$/.exec(repo)?.[1] ?? null;

export const eventsOf = (watch: TaskWatch | undefined): Events => ({ checks: watch?.checks ?? false, issues: watch?.issues ?? false, label: watch?.label ?? "" });

const labelOf = (events: Events): string | null => (events.issues ? events.label.trim() || null : null);

export const sameEvents = (a: Events, b: Events): boolean => a.checks === b.checks && a.issues === b.issues && labelOf(a) === labelOf(b);

/** What to ask the hub for, or null when nothing is watched any more. Tasks are written in the language of who asks. */
export const putOf = (repo: string, events: Events, language: NonNullable<TaskWatchPut["language"]>): TaskWatchPut | null => (events.checks || events.issues ? { repo, checks: events.checks, issues: events.issues, label: labelOf(events), language } : null);
