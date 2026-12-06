// What the up key walks through, above the box: a few earlier messages around the current one, and where it is
// in the list, counting down from the newest as each step goes further back.
import type { HistoryView } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Kbd } from "../ui/kbd";

export function HistoryList({ view, sendKeys, onPick }: { view: HistoryView; sendKeys: string; onPick: (index: number) => void }) {
  return (
    <div className="dropdown-glass absolute inset-x-0 bottom-full z-30 mb-2 rounded-xl p-1 shadow-lg">
      <div className="flex items-center justify-between px-2.5 py-1 text-xs text-muted-foreground">
        <span>{t("Earlier messages")}</span>
        <span role="status" className="tabular-nums">
          {view.at} / {view.of}
        </span>
      </div>
      <ul role="listbox" aria-label={t("Earlier messages")}>
        {view.rows.map((row) => {
          const lines = row.text.split("\n");
          return (
            <li
              key={row.index}
              role="option"
              aria-selected={row.current}
              // The mouse keeps the focus in the box, so the arrows go on from the picked message.
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(row.index);
              }}
              className={cn("flex cursor-default items-baseline gap-3 rounded-lg px-2.5 py-1.5 text-sm", row.current ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60")}
            >
              <span className="min-w-0 flex-1 truncate">{lines[0]}</span>
              {lines.length > 1 ? <span className="shrink-0 text-xs text-muted-foreground">{t("+{count} lines", { count: String(lines.length - 1) })}</span> : null}
            </li>
          );
        })}
      </ul>
      <div className="flex gap-4 px-2.5 py-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>↑↓</Kbd> {t("browse")}
        </span>
        <span className="flex items-center gap-1">
          <Kbd>{sendKeys}</Kbd> {t("send")}
        </span>
        <span className="flex items-center gap-1">
          <Kbd>esc</Kbd> {t("back to your draft")}
        </span>
      </div>
    </div>
  );
}
