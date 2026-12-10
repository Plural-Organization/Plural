// Another coding agent whose past sessions Plural lists (Claude Code, Codex, ...). A daemon newer
// than this page may name one the page does not know yet: it gets its own name and a letter tile
// instead of taking the whole page down.
const KNOWN: Record<string, { logo: string; name: string }> = {
  "claude-code": { logo: "claude_code", name: "Claude Code" },
  codex: { logo: "codex_cli", name: "Codex" },
};

export function foreignAgent(source: string): { logo: string; name: string } {
  const known = KNOWN[source];
  if (known !== undefined) return known;
  const name = source
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return { logo: source, name: name || "Agent" };
}
