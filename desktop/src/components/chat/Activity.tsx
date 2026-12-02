// What the agent is doing right now, drawn as Plural's web client draws it: HeroUI's spinner,
// a verb with running dots, and what it works on in a small mono chip.
import { Spinner } from "@heroui/react";
import type { Activity as Current } from "~/lib/activity";
import { cn } from "~/lib/utils";

const TONE: Record<Current["kind"], string> = {
  approval: "text-warning-foreground",
  tool: "text-foreground/70",
  writing: "text-muted-foreground",
  thinking: "text-foreground/70",
  compacting: "text-muted-foreground",
  waiting: "text-muted-foreground",
};

export function Activity({ activity }: { activity: Current | null }) {
  if (activity === null) return <div role="status" aria-live="polite" />;
  return (
    <div role="status" aria-live="polite" className={cn("flex h-7 min-w-0 items-center gap-2 px-1 text-[13px]", TONE[activity.kind])}>
      <Spinner size="sm" color="current" />
      <span className="min-w-0 truncate text-muted-foreground">
        <span className={cn(activity.kind === "thinking" || activity.kind === "waiting" ? "live-tool-shine" : "")}>{activity.text}</span>
        <span className="activity-dots" aria-hidden="true" />
      </span>
      {activity.detail ? <span className="min-w-0 truncate rounded-md bg-foreground/[0.06] px-1.5 py-px font-mono text-xs text-muted-foreground">{activity.detail}</span> : null}
    </div>
  );
}
