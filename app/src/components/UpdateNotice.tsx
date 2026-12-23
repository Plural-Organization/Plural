// A newer Plural is downloaded: a card above the person's own, at the foot of the sidebar, away from the prompt
// and the problems. With the sidebar closed it is at the top right. Nothing restarts until the person says so.
import { useId } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { putOff, useOffered } from "~/state/update";
import { LogoMark } from "./LogoMark";
import { Button } from "./ui/button";

export function UpdateNotice({ running, floating = false }: { /** Sessions of this computer that a restart stops. */ running: number; floating?: boolean }) {
  const version = useOffered();
  const title = useId();
  if (version === null) return null;
  return (
    <section
      role="status"
      data-update
      aria-labelledby={title}
      className={cn(
        "no-drag toast-in overflow-hidden rounded-xl border bg-popover p-3 text-popover-foreground shadow-[0_20px_50px_-20px_rgb(0_0_0/55%)]",
        "bg-[radial-gradient(120%_90%_at_0%_0%,color-mix(in_srgb,var(--primary)_22%,transparent),transparent_65%)]",
        floating ? "fixed end-4 top-28 z-40 w-72" : "mx-2 mb-[4.375rem] shrink-0",
      )}
    >
      <div className="flex items-start gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <LogoMark className="size-4.5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={title} className="text-sm leading-tight font-semibold">
            {t("Plural {version} is ready", { version })}
          </h2>
          <p className="mt-1 text-2xs leading-relaxed text-pretty text-muted-foreground">
            {running > 0 ? t("A restart stops {count} running {count:session|sessions}; you can continue them after.", { count: running }) : t("Restart now, or it installs when you quit.")}
          </p>
        </div>
      </div>
      <div className="mt-2.5 flex gap-2">
        <Button size="sm" className="flex-1" onClick={() => shell().updateRestart()}>
          {t("Restart")}
        </Button>
        <Button size="sm" variant="outline" onClick={putOff}>
          {t("Later")}
        </Button>
      </div>
    </section>
  );
}
