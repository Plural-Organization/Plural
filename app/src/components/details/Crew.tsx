// The session's sub-agents as a little crew of pixel people, drawn in the style of Plural's logo.
// Idle ones breathe and blink; one at work bobs, works its arms and says what it is doing; one
// that finished hops; one that failed slumps. All CSS, so it costs nothing while nothing runs.
import type { FeedItem } from "@plural/client";
import { useMemo } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { ORBS } from "../chat/Timeline";

type Mood = "idle" | "working" | "done" | "failed";

// 12 × 12: # body, o eye, L / R the arms that move.
const SPRITE = [
  "....####....",
  "...######...",
  "..########..",
  "..#oo##oo#..",
  "..#oo##oo#..",
  "..########..",
  "...######...",
  "L.########.R",
  "LL########RR",
  "...######...",
  "...##..##...",
  "..###..###..",
];

function hash(text: string): number {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

export function Critter({ name, mood, size = 44 }: { name: string; mood: Mood; size?: number }) {
  const [light, middle, deep] = ORBS[hash(name) % ORBS.length]!;
  const body: string[] = [];
  const eyes: string[] = [];
  const left: string[] = [];
  const right: string[] = [];
  SPRITE.forEach((row, y) =>
    [...row].forEach((cell, x) => {
      const rect = `M${x} ${y}h1v1h-1z`;
      if (cell === "#") body.push(rect);
      else if (cell === "o") eyes.push(rect);
      else if (cell === "L") left.push(rect);
      else if (cell === "R") right.push(rect);
    }),
  );
  const id = `critter-${hash(name)}`;
  return (
    <svg viewBox="0 0 12 12" width={size} height={size} shapeRendering="crispEdges" className={cn("critter overflow-visible", `critter-${mood}`)} style={{ animationDelay: `${-(hash(name) % 1000)}ms` }} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={light} />
          <stop offset=".55" stopColor={middle} />
          <stop offset="1" stopColor={deep} />
        </linearGradient>
      </defs>
      <ellipse cx="6" cy="12.2" rx="3.6" ry=".55" className="critter-shadow" fill="black" />
      <g className="critter-body">
        <path d={body.join("")} fill={`url(#${id})`} />
        <path d={left.join("")} fill={middle} className="critter-arm critter-arm-left" />
        <path d={right.join("")} fill={middle} className="critter-arm critter-arm-right" />
        <path d={eyes.join("")} fill="#0b0716" className="critter-eyes" />
      </g>
    </svg>
  );
}

interface Member {
  name: string;
  role: string;
  mood: Mood;
  saying: string;
}

/** Who is on the crew: the defined sub-agents, plus any the agent called that are not defined. */
export function crewOf(agents: { name: string; description: string }[], items: FeedItem[]): Member[] {
  // Sub-agents run here; a teammate's agent runs on their computer, and joins the crew under their name.
  const calls = items.filter((item): item is Extract<FeedItem, { kind: "tool" }> => item.kind === "tool" && (item.call.name === "agent" || item.call.name === "teammate"));
  const latest = new Map<string, Extract<FeedItem, { kind: "tool" }>>();
  for (const call of calls) {
    const name = String(call.call.args["agent"] ?? call.call.args["person"] ?? call.call.subject.split(":")[0] ?? "helper");
    latest.set(name, call);
  }
  const names = [...new Set([...agents.map((agent) => agent.name), ...latest.keys()])];
  return names.map((name) => {
    const call = latest.get(name);
    const description = agents.find((agent) => agent.name === name)?.description ?? "";
    if (call === undefined) return { name, role: description, mood: "idle" as const, saying: "" };
    const task = String(call.call.args["task"] ?? call.call.subject.split(": ").slice(1).join(": "));
    // Its steps, not the line that names it and its model ("explore on the main model").
    const step = call.live.trim().split("\n").filter((line) => line.startsWith("· ")).at(-1)?.replace(/^·\s*/, "") ?? "";
    const mood: Mood = call.status === "running" ? "working" : call.status === "failed" ? "failed" : "done";
    return { name, role: description, mood, saying: mood === "working" ? step || task : mood === "failed" ? t("Something went wrong") : task };
  });
}

export function CrewStage({ agents, items }: { agents: { name: string; description: string }[]; items: FeedItem[] }) {
  const crew = useMemo(() => crewOf(agents, items), [agents, items]);
  if (crew.length === 0) return null;
  const working = crew.filter((member) => member.mood === "working").length;
  return (
    <div className="relative mb-4 overflow-hidden rounded-xl bg-[radial-gradient(120%_90%_at_50%_0%,color-mix(in_srgb,var(--primary)_18%,transparent),transparent_70%)] ring-1 ring-foreground/10">
      <div className="pixel-grid opacity-60" />
      <div className="relative flex items-center justify-between px-3 pt-2.5">
        <span className="text-2xs font-medium tracking-[0.16em] text-muted-foreground uppercase">{t("Crew")}</span>
        <span className="text-2xs text-muted-foreground">{working > 0 ? t("{count} at work", { count: working }) : t("all idle")}</span>
      </div>
      <div className="relative grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-x-1 gap-y-3 px-2 pt-3 pb-3">
        {crew.map((member) => (
          <div key={member.name} className="flex min-w-0 flex-col items-center gap-1 text-center" title={member.role || member.name}>
            <div className="relative h-8 w-full">
              {member.saying && member.mood !== "idle" ? (
                <span className={cn("critter-bubble absolute inset-x-0 bottom-0 mx-auto line-clamp-2 w-fit max-w-full rounded-lg px-1.5 py-0.5 text-3xs leading-tight shadow-sm", member.mood === "failed" ? "bg-destructive/20 text-destructive-foreground" : "bg-popover text-popover-foreground ring-1 ring-foreground/10")}>
                  {member.mood === "working" ? <span className="activity-dots">{member.saying.slice(0, 60)}</span> : member.saying.slice(0, 60)}
                </span>
              ) : null}
            </div>
            <Critter name={member.name} mood={member.mood} />
            <span className="w-full truncate font-mono text-3xs text-foreground/85">{member.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A row of tiny crew members above the composer while sub-agents work. */
export function CrewStrip({ items }: { items: FeedItem[] }) {
  // A teammate's agent has its own row in the timeline, so the strip keeps to this computer's.
  const working = useMemo(() => crewOf([], items.filter((item) => item.kind !== "tool" || (item.call.name !== "teammate" && item.call.name !== "ask_session"))).filter((member) => member.mood === "working"), [items]);
  if (working.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-wrap items-center gap-1.5 px-(--workspace-gutter) pb-1.5">
      {working.map((member) => (
        <div key={member.name} className="flex h-7 max-w-72 min-w-0 items-center gap-2 rounded-full bg-card/85 ps-1 pe-3 ring-1 ring-foreground/10 backdrop-blur-sm" title={member.saying || member.name}>
          <span className="flex size-5.5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-foreground/[0.06]">
            <Critter name={member.name} mood="working" size={16} />
          </span>
          <span className="shrink-0 font-mono text-2xs text-foreground/90">{member.name}</span>
          <span className="activity-dots min-w-0 truncate text-2xs text-muted-foreground">{member.saying && member.saying !== member.name ? member.saying : t("starting")}</span>
        </div>
      ))}
    </div>
  );
}
