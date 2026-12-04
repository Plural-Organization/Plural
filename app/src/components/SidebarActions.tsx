// What is reachable from either sidebar: joining by a link, and mission control.
import { LayoutGridIcon, LinkIcon } from "lucide-react";
import { t } from "~/i18n";

/** Mission control: whether it is open, and how many things wait for this person. */
export interface Mission {
  open: boolean;
  waiting: number;
  onToggle: () => void;
}

export function SidebarActions({ onJoin, mission }: { onJoin: () => void; mission?: Mission }) {
  return (
    <>
      <button
        type="button"
        onClick={onJoin}
        className="flex h-8 w-full items-center gap-2 rounded-[var(--control-radius)] px-(--sidebar-row-content-inset) text-sm hover:bg-sidebar-row-hover"
      >
        <LinkIcon className="size-4 text-(--sidebar-icon-color)" />
        {t("Join a session")}
        <kbd className="ms-auto font-sans text-2xs text-sidebar-muted-foreground">⌘J</kbd>
      </button>
      {mission ? (
        <button
          type="button"
          onClick={mission.onToggle}
          data-active={mission.open || undefined}
          className="group/mission flex h-8 w-full items-center gap-2 rounded-[var(--control-radius)] px-(--sidebar-row-content-inset) text-sm hover:bg-sidebar-row-hover data-active:bg-sidebar-row-selected data-active:font-medium"
        >
          <LayoutGridIcon className="size-4 text-(--sidebar-icon-color)" />
          {t("Mission control")}
          {mission.waiting > 0 ? (
            <span className="ms-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-warning px-1 text-2xs font-semibold text-black tabular-nums" aria-label={t("{count} waiting for you", { count: String(mission.waiting) })}>
              {mission.waiting}
            </span>
          ) : (
            <kbd className="ms-auto font-sans text-2xs text-sidebar-muted-foreground">⌘⇧M</kbd>
          )}
        </button>
      ) : null}
    </>
  );
}
