import type { ForeignSession } from "@plural/client";

/** The other coding agents whose sessions continue in Plural: the logo and name each is shown with. */
export const FOREIGN_AGENTS: Record<ForeignSession["source"], { logo: string; name: string }> = {
  "claude-code": { logo: "claude_code", name: "Claude Code" },
  codex: { logo: "codex_cli", name: "Codex" },
  pi: { logo: "pi", name: "pi" },
};

/** An agent by the source a daemon names. A daemon newer than this page may name one the page does
 * not know yet: it gets its own name and a letter tile instead of taking the whole page down. */
export function foreignAgent(source: string): { logo: string; name: string } {
  const known = (FOREIGN_AGENTS as Record<string, { logo: string; name: string }>)[source];
  if (known !== undefined) return known;
  const name = source
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return { logo: source, name: name || "Agent" };
}
