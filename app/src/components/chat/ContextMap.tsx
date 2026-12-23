// What the agent's context holds right now: one bar up to the point where it is summarized, split
// by what fills it, and the same as a list.
import { compactionPoint, contextGroups, shortTokens, type Command, type ContextGroup, type ContextGroupId, type SessionState } from "@plural/client";
import { useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

type Context = NonNullable<SessionState["context"]>;

const GROUPS: Record<ContextGroupId, { label: string; color: string }> = {
  conversation: { label: "Conversation", color: "var(--series-1)" },
  results: { label: "Tool results", color: "var(--series-2)" },
  summary: { label: "Summary of earlier turns", color: "var(--series-3)" },
  system: { label: "System prompt", color: "var(--series-4)" },
  tools: { label: "Tool descriptions", color: "var(--series-5)" },
  project: { label: "Project notes and skills", color: "var(--series-6)" },
};

function percent(share: number): string {
  return share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`;
}

export function ContextMap({ context, isHost, compacting, send }: { context: Context; isHost: boolean; compacting: boolean; send: (command: Command) => void }) {
  const [pointed, setPointed] = useState<ContextGroupId | null>(null);
  const point = compactionPoint(context);
  const groups = contextGroups(context);
  // Past the point, which one long answer can do, the bar is full and shows the shares of what is there.
  const whole = Math.max(point, context.tokens, 1);
  const free = Math.max(0, point - context.tokens);
  return (
    <section onPointerLeave={() => setPointed(null)}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-medium text-foreground">{t("In the context now")}</h3>
        <span className="text-muted-foreground tabular-nums">
          <span className="text-foreground">{shortTokens(context.tokens)}</span> / {shortTokens(point)}
        </span>
      </div>
      <div className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded bg-foreground/8" aria-hidden>
        {groups.map((group) => (
          <div
            key={group.id}
            onPointerEnter={() => setPointed(group.id)}
            title={`${t(GROUPS[group.id].label)}: ${shortTokens(group.tokens)}`}
            className={cn("h-full min-w-0.5 transition-[width,opacity] duration-300 motion-reduce:transition-none", pointed !== null && pointed !== group.id && "opacity-35")}
            style={{ width: `${(group.tokens / whole) * 100}%`, backgroundColor: GROUPS[group.id].color }}
          />
        ))}
      </div>
      <ul className="mt-2">
        {groups.map((group) => (
          <GroupRow key={group.id} group={group} share={group.tokens / whole} dimmed={pointed !== null && pointed !== group.id} onPoint={() => setPointed(group.id)} />
        ))}
        <li className="flex items-baseline gap-2 px-1 py-0.5 text-muted-foreground">
          <span className="size-2 shrink-0 translate-y-px rounded-[2px] bg-foreground/15" />
          <span className="flex-1">{t("Free until it is summarized")}</span>
          <span className="tabular-nums">{shortTokens(free)}</span>
          <span className="w-9 text-end tabular-nums">{percent(free / whole)}</span>
        </li>
      </ul>
      <div className="mt-2 flex items-center justify-between gap-3 text-muted-foreground">
        <p>
          {context.window_known === false
            ? t("The provider does not say how much this model holds; {window} is assumed", { window: shortTokens(context.window) })
            : t("The model holds {window}", { window: shortTokens(context.window) })}
        </p>
        {isHost ? (
          <Button size="xs" variant="outline" className="shrink-0" disabled={compacting} onClick={() => send({ type: "context.compact" })}>
            {t("Compact now")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function GroupRow({ group, share, dimmed, onPoint }: { group: ContextGroup; share: number; dimmed: boolean; onPoint: () => void }) {
  const { label, color } = GROUPS[group.id];
  // Wraps out of sight where the panel is too narrow for it.
  const largest = group.tools[0];
  return (
    <li onPointerEnter={onPoint} className={cn("flex items-baseline gap-2 rounded px-1 py-0.5 transition-opacity duration-150", dimmed && "opacity-45")}>
      <span className="size-2 shrink-0 translate-y-px rounded-[2px]" style={{ backgroundColor: color }} />
      <span className="flex h-[1lh] min-w-0 flex-1 flex-wrap gap-x-1.5 overflow-hidden" title={group.tools.map((tool) => `${tool.name} ${shortTokens(tool.tokens)}`).join("\n") || undefined}>
        <span className="text-foreground/90">{t(label)}</span>
        {largest ? <span className="text-muted-foreground">{`${largest.name} ${shortTokens(largest.tokens)}`}</span> : null}
      </span>
      <span className="shrink-0 text-foreground/80 tabular-nums">{shortTokens(group.tokens)}</span>
      <span className="w-9 shrink-0 text-end text-muted-foreground tabular-nums">{percent(share)}</span>
    </li>
  );
}
