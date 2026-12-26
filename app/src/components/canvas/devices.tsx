// The widths a page is looked at in: a phone's, a tablet's, or all there is.
import { MonitorIcon, SmartphoneIcon, TabletIcon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { Device } from "~/session/browser";

const DEVICES: { id: Device; label: string; width: number | null; icon: typeof MonitorIcon }[] = [
  { id: "phone", label: "Phone", width: 390, icon: SmartphoneIcon },
  { id: "tablet", label: "Tablet", width: 820, icon: TabletIcon },
  { id: "desktop", label: "Desktop", width: null, icon: MonitorIcon },
];

export interface Fitted {
  /** It is a device's width: drawn as a card in the middle. */
  framed: boolean;
  width: number;
  height: number;
  scale: number;
  left: number;
  top: number;
}

/** Where a page of a device's width goes in a box: one wider than the box shrinks, as in a browser's device toolbar. */
export function fitted(device: Device, box: { width: number; height: number }): Fitted {
  const wanted = DEVICES.find((item) => item.id === device)?.width ?? null;
  if (wanted === null) return { framed: false, width: box.width, height: box.height, scale: 1, left: 0, top: 0 };
  const inset = 24;
  const space = Math.max(0, box.width - inset * 2);
  const scale = space > 0 && space < wanted ? space / wanted : 1;
  return { framed: true, width: wanted, height: Math.max(0, box.height - inset * 2) / scale, scale, left: Math.max(inset, (box.width - wanted * scale) / 2), top: inset };
}

export function DevicePicker({ device, onPick }: { device: Device; onPick: (device: Device) => void }) {
  return (
    <div className="flex items-center rounded-md bg-muted/60 p-0.5" role="radiogroup" aria-label={t("Device width")}>
      {DEVICES.map((item) => (
        <button
          key={item.id}
          type="button"
          role="radio"
          aria-checked={device === item.id}
          aria-label={t(item.label)}
          title={item.width ? `${t(item.label)} · ${item.width}px` : t(item.label)}
          onClick={() => onPick(item.id)}
          className={cn(
            "flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            device === item.id && "bg-background text-foreground shadow-xs",
          )}
        >
          <item.icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
