// The way to the settings at the foot of the sidebar. When a newer Plural for desktop is out a dot lights on it,
// and a click opens About, where the update installs.
import { Settings2Icon } from "lucide-react";
import { t } from "~/i18n";
import { useUpdate } from "~/state/update";
import { Button } from "./ui/button";

export function SettingsButton({ onOpen }: { onOpen: (section: "general" | "about") => void }) {
  const update = useUpdate()?.latest ?? null;
  const label = update === null ? t("Settings") : t("Settings · Plural {version} is available", { version: update });
  return (
    <Button size="icon-sm" variant="ghost" className="relative" data-tour="settings" title={label} aria-label={label} onClick={() => onOpen(update === null ? "general" : "about")}>
      <Settings2Icon />
      {update !== null ? <span aria-hidden className="update-dot absolute end-1 top-1 size-2 rounded-full border border-sidebar bg-primary" /> : null}
    </Button>
  );
}
