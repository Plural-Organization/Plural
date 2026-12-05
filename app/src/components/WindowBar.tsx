// The title bar, the same in the desktop app and in a browser: in the middle it says where one is and
// searches from there. In the desktop app it also moves the window and leaves room for its buttons.
import { PanelLeftOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";

export function WindowBar({ mac, icon, title, onShowSidebar, onSearch, searchKeys, end }: { mac: boolean; icon: ReactNode; title: string; onShowSidebar?: () => void; onSearch: () => void; searchKeys: string; end?: ReactNode }) {
  return (
    // 40px: the window buttons and the Windows overlay are set to it in desktop/electron/main.ts.
    // The two sides are equal while there is room, so the search sits in the middle; in a narrow window it
    // gives way to them instead of lying under them.
    <header data-app-sidebar className="drag-region grid h-10 shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,26rem)_minmax(max-content,1fr)] items-center max-sm:grid-cols-[1fr_auto_auto] gap-2 bg-sidebar text-sidebar-foreground">
      <div className={cn("flex", mac ? "ps-20" : "ps-2")}>
        {onShowSidebar ? (
          <Button size="icon-sm" variant="ghost" title="Show the sidebar (⌘B)" onClick={onShowSidebar}>
            <PanelLeftOpenIcon />
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onSearch}
        className="flex h-7 min-w-0 items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.04] px-1.5 text-xs text-muted-foreground outline-none hover:bg-foreground/[0.08] hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[5px] text-[8px]">
          {icon}
        </span>
        {/* A narrow screen keeps the mark alone, which still opens the search. */}
        <span className="min-w-0 flex-1 truncate text-left max-sm:sr-only">{t("Search {place}", { place: title })}</span>
        <Kbd className="max-sm:hidden">{searchKeys}</Kbd>
      </button>
      {/* Left of the buttons Windows and Linux draw over this end. */}
      <div className="flex justify-end pe-[calc(100vw-env(titlebar-area-width,100vw)-env(titlebar-area-x,0px)+0.5rem)]">{end}</div>
    </header>
  );
}
