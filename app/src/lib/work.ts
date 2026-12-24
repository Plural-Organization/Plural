// What a run of the agent's tool calls did, said in one line, so a finished run can fold into it.
import { t } from "~/i18n";

export type ToolKind = "terminal" | "edit" | "read" | "search" | "context" | "web" | "ask" | "other";

const EDIT_TOOLS = /^(edit|multi_?edit|edit_file|write|write_file|patch|apply_patch|str_replace(_editor)?)$/i;
const SEARCH_TOOLS = /^(grep|glob|search|find|ls|list|list_dir|list_files)$/i;
const READ_TOOLS = /^(read|read_file|view|cat)$/i;
const WEB_TOOLS = /^(web_?fetch|web_?search|fetch|http)$/i;
export const CONTEXT_TOOLS = /^context_(search|read)$/;

export function toolKind(name: string): ToolKind {
  if (CONTEXT_TOOLS.test(name)) return "context";
  if (name === "bash" || name === "shell" || name === "run") return "terminal";
  if (name === "ask_user") return "ask";
  if (EDIT_TOOLS.test(name)) return "edit";
  if (SEARCH_TOOLS.test(name)) return "search";
  if (READ_TOOLS.test(name)) return "read";
  if (WEB_TOOLS.test(name)) return "web";
  return "other";
}

const PHRASE: Record<ToolKind, (count: number) => string> = {
  terminal: (count) => t("ran {count} {count:command|commands}", { count }),
  edit: (count) => t("edited {count} {count:file|files}", { count }),
  read: (count) => t("read {count} {count:file|files}", { count }),
  search: (count) => (count === 1 ? t("searched once") : t("searched {count} {count:time|times}", { count })),
  context: () => t("checked the team's pages"),
  web: (count) => t("opened {count} {count:web page|web pages}", { count }),
  ask: () => t("asked you"),
  other: (count) => t("used {count} {count:tool|tools}", { count }),
};

/** "Ran 3 commands, read 2 files": the kinds in the order the run first used them. */
export function workSummary(names: readonly string[]): string {
  const counts = new Map<ToolKind, number>();
  for (const name of names) {
    const kind = toolKind(name);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const line = [...counts].map(([kind, count]) => PHRASE[kind](count)).join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
