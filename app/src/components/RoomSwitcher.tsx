// The rooms opened last, shown while Ctrl is held after Ctrl+Tab (ADR 0040). Tab steps on, Shift+Tab
// back; letting go of Ctrl opens the one picked, Escape opens none. The list does not reorder while it
// is shown.
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { RoomState } from "~/lib/roomState";
import { StateDot } from "./hub/SidebarRooms";

export interface SwitchRoom {
  id: string;
  title: string;
  hint: string | null;
  state: RoomState;
}

export function RoomSwitcher({ rooms, picked, current }: { rooms: SwitchRoom[]; picked: number; current: string | null }) {
  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-start justify-center pt-[14vh]">
      {/* The list takes no focus (Ctrl stays held): the pick is read out instead. */}
      <p className="sr-only" aria-live="polite">{rooms[picked]?.title ?? ""}</p>
      <div role="listbox" aria-label={t("Recent")} className="w-[min(26rem,90vw)] rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg">
        <p className="px-2.5 pt-1 pb-1.5 text-2xs font-medium text-muted-foreground">{t("Recent")}</p>
        {rooms.map((room, index) => (
          <div key={room.id} role="option" aria-selected={index === picked} className={cn("flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm", index === picked && "bg-accent")}>
            <StateDot state={room.state} />
            <span className="min-w-0 flex-1 truncate">{room.title}</span>
            <span className="max-w-[45%] shrink-0 truncate text-2xs text-muted-foreground">{room.id === current ? t("Now") : room.hint}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
