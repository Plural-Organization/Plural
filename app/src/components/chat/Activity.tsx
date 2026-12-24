// What the agent is doing right now: the working dots, the verb, how long it has been at it, and
// what it works on in a small mono chip.
import type { Activity as Current } from "@plural/client";
import { useEffect, useState } from "react";
import { heard } from "~/i18n/heard";
import { cn } from "~/lib/utils";
import { Spinner } from "../ui/spinner";

const TONE: Record<Current["kind"], string> = {
  approval: "text-warning-foreground",
  tool: "text-foreground/70",
  writing: "text-muted-foreground",
  thinking: "text-foreground/70",
  compacting: "text-muted-foreground",
  waiting: "text-muted-foreground",
};

/** Seconds since this activity began. Kept from screen readers: a polite region would read it every second. */
function Elapsed() {
  const [start] = useState(Date.now);
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - start) / 1000);
  if (seconds < 1) return null;
  return (
    <span aria-hidden="true" className="shrink-0 text-muted-foreground/70 tabular-nums">
      {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}
    </span>
  );
}

export function Activity({ activity }: { activity: Current | null }) {
  if (activity === null) return <div role="status" aria-live="polite" />;
  return (
    <div role="status" aria-live="polite" className={cn("flex h-7 min-w-0 items-center gap-2 px-1 text-[13px]", TONE[activity.kind])}>
      <Spinner size="sm" />
      <span className="min-w-0 truncate text-muted-foreground">
        {heard(activity.text)}
        <span className="activity-dots" aria-hidden="true" />
      </span>
      {activity.detail ? <span className="min-w-0 truncate rounded-md bg-foreground/[0.06] px-1.5 py-px font-mono text-xs text-muted-foreground">{activity.detail}</span> : null}
      {/* A new activity starts its own count. */}
      <Elapsed key={`${activity.kind}\0${activity.text}\0${activity.detail}`} />
    </div>
  );
}
