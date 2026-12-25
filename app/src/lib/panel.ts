// The one panel beside a session's chat: its own tabs (the changes, the people, the agent), and the tools opened
// from its plus, each a tab of its own until it is closed. What is open is worked out here, apart from drawing it.

export type Tool = "preview" | "terminal" | "board" | "doc";
/** The panel's own pages. Those of the agent open from its tab; plugins and the trace from the session's menu. */
export type Page = "changes" | "people" | "agent" | "skills" | "mcp" | "agents" | "rules" | "plugins" | "trace";
export type PanelTab = Page | Tool;

export interface Panel {
  /** What it shows; null while it is hidden. */
  tab: PanelTab | null;
  /** The tools that have a tab, in the order they were opened. */
  tools: Tool[];
  /** The page to go back to when the last tool closes; null when the panel was opened by a tool. */
  back: Page | null;
  /** What it showed when it was hidden, to open on again. */
  last: PanelTab | null;
}

export const HIDDEN: Panel = { tab: null, tools: [], back: null, last: null };

const PAGES: Record<Page, true> = { changes: true, people: true, agent: true, skills: true, mcp: true, agents: true, rules: true, plugins: true, trace: true };
const TOOLS: Record<Tool, true> = { preview: true, terminal: true, board: true, doc: true };
const OF_AGENT: ReadonlySet<PanelTab> = new Set<Page>(["agent", "skills", "mcp", "agents", "rules"]);

export const isTool = (tab: PanelTab | null): tab is Tool => tab !== null && tab in TOOLS;

/** The page a stored word names, or null: an earlier version kept words that are no page now. */
export const pageOf = (stored: string | null): Page | null => (stored !== null && Object.hasOwn(PAGES, stored) ? (stored as Page) : null);

/** The tab that is lit for what is shown: the agent's pages are behind its tab, some pages have none. */
export function litTab(tab: PanelTab | null): PanelTab | null {
  if (OF_AGENT.has(tab!)) return "agent";
  return tab === "plugins" || tab === "trace" ? null : tab;
}

export function openTab(panel: Panel, tab: PanelTab): Panel {
  if (!isTool(tab)) return { ...panel, tab, back: tab };
  // A panel that was hidden is hidden again once the tool goes.
  const back = panel.tab === null ? null : panel.back;
  return { ...panel, tab, tools: panel.tools.includes(tab) ? panel.tools : [...panel.tools, tab], back };
}

export const hidePanel = (panel: Panel): Panel => (panel.tab === null ? panel : { ...panel, tab: null, last: panel.tab });

/** Takes a tool's tab away; one that was shown gives way to the tool beside it, then to the page it was opened from. */
export function closeTool(panel: Panel, tool: Tool): Panel {
  const at = panel.tools.indexOf(tool);
  if (at === -1) return panel;
  const tools = panel.tools.filter((item) => item !== tool);
  return { ...panel, tools, tab: panel.tab === tool ? (tools[at] ?? tools.at(-1) ?? panel.back) : panel.tab };
}

/** What a key does for a tab: opens it; pressed again, puts a tool behind the page it was opened from. */
export function toggleTab(panel: Panel, tab: PanelTab): Panel {
  if (panel.tab !== tab) return openTab(panel, tab);
  return isTool(tab) && panel.back !== null ? { ...panel, tab: panel.back } : hidePanel(panel);
}

/** The hidden panel shown again, on what it was hidden with; `first` is for one that was never open. */
export function reopened(panel: Panel, first: Page): Panel {
  const { last } = panel;
  return openTab(panel, last !== null && (!isTool(last) || panel.tools.includes(last)) ? last : (panel.back ?? first));
}

/** The page to keep for the next session that opens: none when the panel is hidden, or was opened only by a tool. */
export const keptPage = (panel: Panel): Page | null => (isTool(panel.tab) ? panel.back : panel.tab);
