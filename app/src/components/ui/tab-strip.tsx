// A row of tabs that open and close, inside a tool of the session's panel: its terminals, web pages and documents.
import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "./button";
import { pickWithArrows } from "./segmented";
import { Tip } from "./tip";

export interface StripTab {
  id: string;
  title: string;
  /** What a hover says, when it is more than the title. */
  hint?: string;
  icon?: ReactNode;
  /** The program or page in it is over. */
  over?: boolean;
  /** It stays: there is nothing to close. */
  fixed?: boolean;
}

interface TabStripProps {
  label: string;
  tabs: StripTab[];
  picked: string | null;
  onPick: (id: string) => void;
  onClose: (id: string) => void;
  /** What stands right after the tabs: a plus, or a menu. */
  children?: ReactNode;
}

export function TabStrip({ label, tabs, picked, onPick, onClose, children }: TabStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [picked, tabs.length]);
  return (
    <>
      <div ref={strip} role="tablist" aria-label={label} onKeyDown={pickWithArrows} className="scrollbar-none flex min-w-0 items-center gap-1 overflow-x-auto">
        {tabs.map((item) => {
          const on = item.id === picked;
          return (
            <div key={item.id} className={cn("group/tab relative flex h-7 max-w-44 shrink-0 items-center rounded-lg text-xs transition-colors duration-150 phone:h-9", on ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground")}>
              <button
                type="button"
                role="tab"
                aria-selected={on}
                title={item.hint}
                onClick={() => onPick(item.id)}
                onAuxClick={(event) => event.button === 1 && item.fixed !== true && onClose(item.id)}
                className={cn("flex h-full min-w-0 items-center gap-1.5 rounded-lg ps-2.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", item.fixed === true ? "pe-2.5" : "pe-7")}
              >
                {item.icon}
                <span className={cn("truncate", item.over === true && "line-through opacity-60")}>{item.title}</span>
              </button>
              {item.fixed === true ? null : (
                <button
                  type="button"
                  aria-label={t("Close {name}", { name: item.title })}
                  onClick={() => onClose(item.id)}
                  className={cn("absolute end-1 flex size-5 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/tab:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none phone:opacity-70", on && "opacity-70")}
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {children}
    </>
  );
}

export function NewTabButton({ label, disabled = false, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Tip label={label}>
      <Button size="icon-xs" variant="ghost-muted" aria-label={label} disabled={disabled} onClick={onClick}>
        <PlusIcon />
      </Button>
    </Tip>
  );
}
