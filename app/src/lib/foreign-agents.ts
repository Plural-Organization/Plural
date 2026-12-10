import type { ForeignSession } from "@plural/client";

/** The other coding agents whose sessions continue in Plural: the logo and name each is shown with. */
export const FOREIGN_AGENTS: Record<ForeignSession["source"], { logo: string; name: string }> = {
  "claude-code": { logo: "claude_code", name: "Claude Code" },
  codex: { logo: "codex_cli", name: "Codex" },
  pi: { logo: "pi", name: "pi" },
};
