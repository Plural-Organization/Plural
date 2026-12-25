// The one panel beside a session's chat. Its own tabs come first and are always there: the changes, the people, the
// agent. The preview, the terminal, the board and the documents open from the plus, each as a tab beside them.
import { FileTextIcon, GlobeIcon, PenToolIcon, PlusIcon, TerminalIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { usePhone } from "~/lib/device";
import { isTool, litTab, type Panel, type PanelTab, type Tool } from "~/lib/panel";
import { cn } from "~/lib/utils";
import { useShortcutKeys } from "~/state/shortcuts";
import { FullButton } from "./canvas/CanvasPane";
import { ResizeHandle } from "./ResizeHandle";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuShortcut, MenuTrigger } from "./ui/menu";
import { pickWithArrows } from "./ui/segmented";
import { Tip } from "./ui/tip";

const TOOLS: Record<Tool, { label: string; note: string; icon: typeof GlobeIcon }> = {
  preview: { label: "Preview", note: "A site from this computer, for everyone here", icon: GlobeIcon },
  terminal: { label: "Terminal", note: "Your own commands, nobody else sees them", icon: TerminalIcon },
  board: { label: "Board", note: "Draw together with the team and the agent", icon: PenToolIcon },
  doc: { label: "Documents", note: "Texts and pages from this session", icon: FileTextIcon },
};

// Where pages open in tabs of one's own, the tool is a browser, and what everyone sees is one tab of it.
const BROWSER = { label: "Browser", note: "Your app and any site, in tabs only you see", icon: GlobeIcon };

const PAGES: { id: PanelTab; label: string }[] = [
  { id: "changes", label: "Changes" },
  { id: "people", label: "People" },
  { id: "agent", label: "Agent" },
];

interface SessionPanelProps {
  panel: Panel;
  onTab: (tab: PanelTab) => void;
  onCloseTool: (tool: Tool) => void;
  onClose: () => void;
  /** Git can be read here: without it there is no tab for the changes. */
  hasChanges: boolean;
  /** The tools there are to open in this session. */
  available: Tool[];
  /** Pages open in tabs of this person's own. */
  browser: boolean;
  /** The tools with something going on in them, seen or not. */
  running: Tool[];
  /** The width of the pages, and of the tools, which need more. */
  width: number;
  onWidth: (width: number) => void;
  /** Buttons of the tool that is shown. */
  actions?: ReactNode;
  children: ReactNode;
}

export function SessionPanel({ panel, onTab, onCloseTool, onClose, hasChanges, available, browser, running, width, onWidth, actions, children }: SessionPanelProps) {
  const about = (tool: Tool) => (tool === "preview" && browser ? BROWSER : TOOLS[tool]);
  const keys = useShortcutKeys();
  const phone = usePhone();
  const { tab, tools } = panel;
  const lit = litTab(tab);
  const tool = isTool(tab) ? tab : null;
  const [fulls, setFulls] = useState<Partial<Record<Tool, boolean>>>({});
  const full = tool !== null && !phone && (fulls[tool] ?? false);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[data-front], [aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [lit, tools.length]);
  const quiet = running.some((item) => !tools.includes(item));
  const tabClass = (on: boolean) =>
    cn("flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none phone:h-10 phone:text-sm", on ? "text-foreground" : "text-muted-foreground hover:text-foreground");

  return (
    <aside
      aria-label={t("Session details")}
      className={cn(
        "z-30 flex flex-col border-s",
        phone
          ? "absolute inset-0 border-s-0 bg-card"
          : full
            ? "absolute inset-0 bg-background"
            : tool !== null
              ? // A tool too: where the chat's least width and its own do not fit side by side.
                "absolute inset-y-0 end-0 max-w-[calc(100%-2rem)] min-w-[min(20rem,45%)] shrink bg-background @2xl:relative @2xl:max-w-[70%]"
              : // Below the wide layout a page floats over the chat.
                "absolute inset-y-0 end-0 max-w-[min(22rem,calc(100%-2rem))] min-w-[min(17.5rem,100%)] shrink animate-panel-in bg-card shadow-[0_24px_64px_-24px_rgb(0_0_0/45%)] @4xl:relative @4xl:max-w-[45%] @4xl:bg-sidebar/40 @4xl:shadow-none",
      )}
      style={phone || full ? undefined : { width }}
      onKeyDown={(event) => {
        // Escape closes a document only from inside it; the board, the preview and the terminal keep theirs.
        if (tab === "doc" && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onCloseTool("doc");
        }
      }}
    >
      {phone || full ? null : <ResizeHandle side="right" width={width} onWidth={onWidth} />}
      <header className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b px-1.5">
        <div ref={strip} role="tablist" aria-label={t("Session details")} onKeyDown={pickWithArrows} className="no-drag scrollbar-none flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {PAGES.filter((item) => item.id !== "changes" || hasChanges).map((item) => (
            <button key={item.id} type="button" role="tab" data-tour={item.id === "changes" ? "changes-tab" : item.id === "people" ? "people-tab" : undefined} aria-selected={lit === item.id} onClick={() => onTab(item.id)} className={cn(tabClass(lit === item.id), lit === item.id && "bg-accent ring-1 ring-foreground/8 ring-inset")}>
              {t(item.label)}
            </button>
          ))}
          {tools.length > 0 ? <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" /> : null}
          {tools.map((item) => {
            const on = lit === item;
            const { label, icon: Icon } = about(item);
            const dot = running.includes(item);
            // Only the one in front has room for its name: the rest are their icons.
            if (!on)
              return (
                <Tip key={item} label={t(label)}>
                  <button type="button" role="tab" aria-selected={false} aria-label={t(label)} onClick={() => onTab(item)} onAuxClick={(event) => event.button === 1 && onCloseTool(item)} className={cn(tabClass(false), "relative px-1.5")}>
                    <Icon className="size-3.5" />
                    {dot ? <span className="absolute end-1 top-1 size-1.5 rounded-full bg-success ring-2 ring-background" aria-hidden /> : null}
                  </button>
                </Tip>
              );
            return (
              <span key={item} data-front className="flex shrink-0 items-center rounded-md bg-accent ring-1 ring-foreground/8 ring-inset">
                <button type="button" role="tab" aria-selected onAuxClick={(event) => event.button === 1 && onCloseTool(item)} className={cn(tabClass(true), "pe-1")}>
                  {dot ? <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden /> : null}
                  {t(label)}
                </button>
                <button type="button" aria-label={t("Close {name}", { name: t(label) })} onClick={() => onCloseTool(item)} className="me-1 flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none phone:size-8">
                  <XIcon className="size-3" />
                </button>
              </span>
            );
          })}
        </div>
        <Menu>
          <Tip label={t("Open beside the chat")}>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" data-tour="tools" className="no-drag relative shrink-0" aria-label={t("Open beside the chat")} />}>
              <PlusIcon />
              {quiet ? <span className="absolute end-0.5 top-0.5 size-1.5 rounded-full bg-success ring-2 ring-background" aria-hidden /> : null}
            </MenuTrigger>
          </Tip>
          <MenuPopup align="end" className="min-w-72">
            {available.map((item) => {
              const { label, note, icon: Icon } = about(item);
              return (
                <MenuItem key={item} onClick={() => onTab(item)} className="py-1.5">
                  <Icon />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm">
                      {t(label)}
                      {running.includes(item) ? <span className="size-1.5 rounded-full bg-success" aria-hidden /> : null}
                    </span>
                    <span className="block text-2xs text-muted-foreground">{t(note)}</span>
                  </span>
                  {item === "doc" ? null : <MenuShortcut>{keys(item)}</MenuShortcut>}
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>
        <span className="min-w-0 grow" />
        <div className="no-drag flex shrink-0 items-center gap-0.5">
          {actions}
          {tool !== null ? <FullButton full={full} onFull={(next) => setFulls({ ...fulls, [tool]: next })} /> : null}
          <Tip label={t("Hide")} keys={keys("details")}>
            <Button size="icon-xs" variant="ghost-muted" aria-label={t("Hide")} onClick={onClose}>
              <XIcon />
            </Button>
          </Tip>
        </div>
      </header>
      {children}
    </aside>
  );
}
