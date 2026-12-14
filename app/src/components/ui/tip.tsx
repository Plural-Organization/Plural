// A styled tooltip for an icon or compact control, with its keyboard shortcut when it has one.
// Replaces the browser's `title`, which is slow, unstyled and cannot show keys.
import type { ReactElement, ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Kbd } from "./kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

export function Tip({ label, keys, side = "bottom", align, className, disabled = false, children }: { label: ReactNode; keys?: string | null; side?: "top" | "bottom" | "left" | "right"; align?: "start" | "center" | "end"; className?: string; disabled?: boolean; children: ReactElement }) {
  return (
    <Tooltip disabled={disabled}>
      <TooltipTrigger delay={450} render={children} />
      <TooltipPopup side={side} {...(align ? { align } : {})} className={cn("max-w-72", className)}>
        <span className="flex items-center gap-2">
          <span className="min-w-0">{label}</span>
          {keys ? <Kbd className="h-4 min-w-4 px-1 font-mono text-3xs">{keys}</Kbd> : null}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}
