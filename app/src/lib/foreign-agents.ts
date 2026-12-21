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

/** Agents a person may also use whose sessions Plural cannot read yet: shown as not available, never faked. */
export const NOT_YET: readonly { logo: string; name: string }[] = [
  { logo: "gemini_cli", name: "Gemini CLI" },
  { logo: "cursor_cli", name: "Cursor" },
  { logo: "copilot_cli", name: "GitHub Copilot" },
  { logo: "opencode_cli", name: "OpenCode" },
  { logo: "qwen_cli", name: "Qwen Code" },
];

/** A folder other agents worked in, with what they left there. */
export interface ForeignProject {
  /** The folder's whole path. */
  folder: string;
  sessions: number;
  /** The agents that worked in it, the one with the newest session first. */
  sources: string[];
  updatedAt: string;
}

/** How many projects the first run offers ticked: the ones a person is likely still working in. */
export const OFFERED_PROJECTS = 6;

/**
 * Other agents' sessions grouped by the folder they worked in, the most recent folder first.
 * A session whose folder this app is not told the path of (a page) belongs to none.
 */
export function foreignProjects(sessions: readonly { source: string; updated_at: string; project: { path?: string } }[]): ForeignProject[] {
  const found = new Map<string, ForeignProject>();
  for (const session of [...sessions].sort((a, b) => b.updated_at.localeCompare(a.updated_at))) {
    const folder = session.project.path;
    if (folder === undefined) continue;
    const project = found.get(folder) ?? { folder, sessions: 0, sources: [], updatedAt: session.updated_at };
    project.sessions += 1;
    if (!project.sources.includes(session.source)) project.sources.push(session.source);
    found.set(folder, project);
  }
  return [...found.values()];
}

/** The end of the path a folder lies in: two folders of one name are told apart by it. */
export function whereabouts(folder: string): string {
  const parts = folder.split(/[\\/]/).filter(Boolean).slice(0, -1);
  return parts.length <= 2 ? parts.join("/") : `…/${parts.slice(-2).join("/")}`;
}
