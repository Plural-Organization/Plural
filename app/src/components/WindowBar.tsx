// The desktop app's own title bar, across the whole window: it moves the window, leaves room for the
// system's window buttons and says where one is.
import { PanelLeftOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "./ui/button";

export function WindowBar({ mac, icon, title, onShowSidebar }: { mac: boolean; icon: ReactNode; title: string; onShowSidebar?: () => void }) {
  return (
    // 40px: the window buttons and the Windows overlay are set to it in desktop/electron/main.ts.
    <header data-app-sidebar className="drag-region relative flex h-10 shrink-0 items-center justify-center bg-sidebar text-sidebar-foreground">
      {onShowSidebar ? (
        <Button size="icon-sm" variant="ghost" className={cn("no-drag absolute", mac ? "start-20" : "start-2")} title="Show the sidebar (⌘B)" onClick={onShowSidebar}>
          <PanelLeftOpenIcon />
        </Button>
      ) : null}
      <span className="flex max-w-[50%] min-w-0 items-center gap-1.5 text-xs font-semibold">
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[5px] text-[8px]">
          {icon}
        </span>
        <span className="truncate">{title}</span>
      </span>
    </header>
  );
}
