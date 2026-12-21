/** How hard a model thinks, as the host names it and as it is shown. */
export const EFFORTS: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum" };

/** "Claude Code · claude-opus-5-5 · high" as the host names its agent; the effort only when one was picked. */
export function parseAgent(agent: string): { label: string; model: string; effort: string } {
  const [label = "", ...rest] = agent.split(" · ");
  const effort = rest.length > 1 && rest.at(-1)! in EFFORTS ? rest.pop()! : "";
  return { label, model: rest.join(" · "), effort };
}
