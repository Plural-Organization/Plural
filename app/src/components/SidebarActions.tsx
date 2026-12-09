// What is reachable from either sidebar: joining by a link, and mission control.
import { InboxIcon, LayoutGridIcon, LinkIcon } from "lucide-react";
import { t } from "~/i18n";

/** Mission control: whether it is open, and how many things wait for this person. */
export interface Mission {
  open: boolean;
  waiting: number;
  onToggle: () => void;
}

/** A way to somewhere at the head of a sidebar. */
export const NAV_ROW = "flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-foreground/5 hover:text-sidebar-foreground data-active:bg-foreground/10 data-active:text-sidebar-foreground";

/** On a narrow sidebar a long label is cut short, never wrapped. */
export const NAV_LABEL = "min-w-0 flex-1 truncate text-start";

/** The inbox entry: how many items were not looked at yet. */
export interface InboxEntry {
  waiting: number;
  onOpen: () => void;
}

export function SidebarActions({ onJoin, mission, inbox }: { onJoin: () => void; mission?: Mission; inbox?: InboxEntry }) {
  return (
    <>
      <button
        type="button"
        onClick={onJoin}
        className={NAV_ROW}
      >
        <LinkIcon className="size-5" />
        <span className={NAV_LABEL}>{t("Join a session")}</span>
        <kbd className="ms-auto font-sans text-2xs text-sidebar-muted-foreground">⌘J</kbd>
      </button>
      {inbox ? (
        <button type="button" onClick={inbox.onOpen} className={NAV_ROW}>
          <InboxIcon className="size-5" />
          <span className={NAV_LABEL}>{t("Inbox")}</span>
          {inbox.waiting > 0 ? (
            <span className="ms-auto flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-warning px-1 text-2xs font-semibold text-black tabular-nums" aria-label={t("{count} waiting for you", { count: String(inbox.waiting) })}>
              {inbox.waiting}
            </span>
          ) : null}
        </button>
      ) : null}
      {mission ? (
        <button
          type="button"
          onClick={mission.onToggle}
          data-active={mission.open || undefined}
          className={NAV_ROW}
        >
          <LayoutGridIcon className="size-5" />
          <span className={NAV_LABEL}>{t("Mission control")}</span>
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
