// The whole session as a graph: who started runs, and what the agent called, added up.
import { callGraph, compactDuration, compactTokens, type GraphNode, type Span } from "@plural/client";
import { useMemo, useState } from "react";
import { t } from "~/i18n";
import { layoutGraph, NODE } from "~/lib/traceGraph";
import { cn } from "~/lib/utils";

const FILL: Record<GraphNode["kind"], string> = { person: "fill-primary", agent: "fill-sky-500", model: "fill-violet-500", tool: "fill-emerald-500" };

const short = (label: string) => (label.length > 22 ? `${label.slice(0, 21)}…` : label);

export function CallGraphView({ spans, name }: { spans: readonly Span[]; name: (actorId: string) => string }) {
  const layout = useMemo(() => layoutGraph(callGraph(spans, name)), [spans, name]);
  const [picked, setPicked] = useState<string | null>(null);
  if (layout.nodes.length === 0) return <p className="py-6 text-center text-xs text-muted-foreground">{t("No run has been traced in this session yet.")}</p>;
  const near = new Set<string>(picked === null ? [] : [picked]);
  for (const edge of layout.edges) {
    if (edge.from === picked) near.add(edge.to);
    if (edge.to === picked) near.add(edge.from);
  }
  const shown = layout.nodes.find((node) => node.id === picked) ?? null;
  const calls = (node: GraphNode) => (node.kind === "person" ? t("{count} runs", { count: String(node.calls) }) : t("{count} calls", { count: String(node.calls) }));
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-auto rounded-xl bg-foreground/[0.03] ring-1 ring-foreground/8">
        <svg width={layout.width} height={layout.height} role="img" aria-label={t("Who called what in this session")}>
          {layout.edges.map((edge) => (
            <path
              key={`${edge.from}>${edge.to}`}
              d={edge.path}
              strokeWidth={edge.width}
              className={cn("fill-none stroke-foreground/20 transition-opacity", picked !== null && (edge.from === picked || edge.to === picked ? "stroke-primary" : "opacity-30"))}
            />
          ))}
          {layout.nodes.map((node) => (
            <g
              key={node.id}
              transform={`translate(${node.x} ${node.y})`}
              tabIndex={0}
              aria-label={`${node.label}: ${calls(node)}${node.tokens > 0 ? `, ${compactTokens(node.tokens)}` : ""}`}
              className={cn("outline-none transition-opacity", picked !== null && !near.has(node.id) && "opacity-35")}
              onMouseEnter={() => setPicked(node.id)}
              onMouseLeave={() => setPicked(null)}
              onFocus={() => setPicked(node.id)}
              onBlur={() => setPicked(null)}
            >
              <rect width={NODE.width} height={NODE.height} rx={10} className={cn("fill-card stroke-foreground/12", node.id === picked && "stroke-primary")} />
              <rect x={0} y={12} width={3} height={NODE.height - 24} rx={1.5} className={FILL[node.kind]} />
              <text x={14} y={24} className="fill-foreground text-xs font-medium">
                {short(node.label)}
              </text>
              <text x={14} y={43} className="fill-muted-foreground text-2xs">
                {`${calls(node)}${node.tokens > 0 ? ` · ${compactTokens(node.tokens)}` : ""}`}
              </text>
              {node.failed > 0 ? (
                <text x={NODE.width - 12} y={43} textAnchor="end" className="fill-destructive text-2xs">
                  {t("{count} failed", { count: String(node.failed) })}
                </text>
              ) : null}
            </g>
          ))}
        </svg>
      </div>
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {shown === null
          ? t("Point at a node to see what it called and what called it.")
          : [shown.label, calls(shown), shown.tokens > 0 ? compactTokens(shown.tokens) : "", shown.durationMs > 0 ? compactDuration(shown.durationMs) : ""].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}
