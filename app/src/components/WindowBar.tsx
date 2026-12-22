// The title bar, the same in the desktop app and in a browser: in the middle it says where one is and
// searches from there. In the desktop app it also moves the window and leaves room for its buttons.
import { ArrowLeftIcon, ArrowRightIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "~/i18n";
import type { Action } from "~/lib/shortcuts";
import { cn } from "~/lib/utils";
import { useShortcutKeys } from "~/state/shortcuts";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";

export interface BarNav {
  canBack: boolean;
  canForward: boolean;
  back: () => void;
  forward: () => void;
}

export function WindowBar({ mac, icon, title, sidebarHidden, onToggleSidebar, nav, onSearch, end }: { mac: boolean; icon: ReactNode; title: string; sidebarHidden: boolean; onToggleSidebar: () => void; nav: BarNav; onSearch: () => void; end?: ReactNode }) {
  const keys = useShortcutKeys();
  const hint = (text: string, action: Action) => (keys(action) === null ? text : `${text} (${keys(action)})`);
  const sidebar = hint(t(sidebarHidden ? "Show the sidebar" : "Hide the sidebar"), "sidebar");
  return (
    // 40px: the window buttons and the Windows overlay are set to it in desktop/electron/main.ts.
    // The two sides are equal while there is room, so the search sits in the middle; in a narrow window it
    // gives way to them instead of lying under them.
    <header data-app-sidebar className="drag-region grid h-10 shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,26rem)_minmax(max-content,1fr)] items-center max-sm:grid-cols-[1fr_auto_auto] gap-2 bg-sidebar text-sidebar-foreground phone:h-14 phone:grid-cols-[minmax(0,1fr)_auto] phone:ps-3">
      <div className={cn("flex items-center gap-0.5 phone:hidden", mac ? "ps-20" : "ps-2")}>
        <Button size="icon-sm" variant="ghost" title={sidebar} aria-label={sidebar} onClick={onToggleSidebar}>
          {sidebarHidden ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
        </Button>
        <Button size="icon-sm" variant="ghost" title={hint(t("Back"), "back")} aria-label={t("Back")} disabled={!nav.canBack} onClick={nav.back}>
          <ArrowLeftIcon />
        </Button>
        <Button size="icon-sm" variant="ghost" title={hint(t("Forward"), "forward")} aria-label={t("Forward")} disabled={!nav.canForward} onClick={nav.forward}>
          <ArrowRightIcon />
        </Button>
      </div>
      <button
        type="button"
        onClick={onSearch}
        className="flex h-7 min-w-0 items-center gap-1.5 phone:h-10 phone:gap-2.5 phone:rounded-xl phone:px-3 phone:text-sm rounded-lg border border-border bg-foreground/[0.04] px-1.5 text-xs text-muted-foreground outline-none hover:bg-foreground/[0.08] hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[5px] text-[8px]">
          {icon}
        </span>
        {/* A narrow screen keeps the mark alone, which still opens the search. */}
        <span className="min-w-0 flex-1 truncate text-left max-sm:sr-only phone:not-sr-only">{t("Search {place}", { place: title })}</span>
        {keys("search") ? <Kbd className="max-sm:hidden phone:hidden">{keys("search")}</Kbd> : null}
      </button>
      {/* Left of the buttons Windows and Linux draw over this end. */}
      <div className="flex justify-end pe-[calc(100vw-env(titlebar-area-width,100vw)-env(titlebar-area-x,0px)+0.5rem)]">{end}</div>
    </header>
  );
}
