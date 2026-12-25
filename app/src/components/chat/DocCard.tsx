// What stands in the chat for a document that lives in the canvas beside it.
import { createContext } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";

/** Opens a document of this session in the canvas; null where there is no canvas to open. */
export const OpenDoc = createContext<((id: string) => void) | null>(null);

const PREVIEW_LINES = 4;

/** The lines a card shows: the first ones, or while it is being written the last, so the writing is seen. */
export function previewLines(text: string, writing: boolean): string {
  const lines = text.trimEnd().split("\n");
  return (writing ? lines.slice(-PREVIEW_LINES) : lines.slice(0, PREVIEW_LINES)).join("\n");
}

export function DocCard({ title, meta, preview, writing = false, onOpen }: { title: string; meta: string; preview: string; writing?: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t("Open {title} in the canvas", { title })}
      className="block w-full min-w-0 overflow-hidden rounded-xl bg-foreground/[0.03] text-left ring-1 ring-foreground/10 outline-none transition-colors duration-150 ring-inset hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex items-baseline gap-2 border-b border-foreground/8 px-3.5 py-2">
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{title}</span>
        <span className="shrink-0 text-2xs text-muted-foreground">{meta}</span>
        <span className="ms-auto shrink-0 text-2xs text-primary">{t("open")} ›</span>
      </span>
      <span aria-hidden className={cn(
          "block overflow-hidden px-3.5 py-2 font-mono text-xs leading-relaxed whitespace-pre text-muted-foreground",
          writing ? "[mask-image:linear-gradient(to_top,black_55%,transparent)]" : "[mask-image:linear-gradient(to_bottom,black_55%,transparent)]",
        )}
      >
        {previewLines(preview, writing)}
      </span>
    </button>
  );
}
