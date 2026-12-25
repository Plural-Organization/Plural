// The first-run notice about usage data: what is sent, that it is linked to the Plural account,
// what never is, and where to turn it off. It waits in a corner until answered, without taking the
// focus or covering the setup, and nothing is sent until then.
import { ChartNoAxesColumnIcon } from "lucide-react";
import { useId, useState } from "react";
import { t } from "~/i18n";
import { firstRunDone, PRIVACY_URL, setAnalytics, useAnalytics } from "~/lib/analytics";
import { shell } from "~/platform";
import { Button } from "./ui/button";

export const USAGE_TEXT = {
  what: "Plural sends which features you use, how long the agent works and whether something failed. When you sign in, it is linked to your Plural account.",
  never: "Message text, code and file names are never sent.",
} as const;

export function UsageNotice({ firstRunOver }: { firstRunOver: boolean }) {
  const status = useAnalytics();
  const [busy, setBusy] = useState(false);
  const title = useId();
  if (status === null || !status.active || (status.consent !== "unknown" && !status.outdated)) return null;
  const answer = async (on: boolean) => {
    setBusy(true);
    try {
      await setAnalytics(on);
      // Someone already past the setup tour (or never shown it) has finished the first run.
      if (on && firstRunOver) firstRunDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-labelledby={title}
      className="usage-notice fixed end-3 bottom-3 z-40 flex w-[min(21rem,calc(100vw-1.5rem))] flex-col gap-2.5 rounded-xl border bg-popover p-3.5 text-popover-foreground shadow-[0_20px_50px_-20px_rgb(0_0_0/55%)]"
    >
      <h2 id={title} className="flex items-center gap-2 text-sm font-semibold">
        <ChartNoAxesColumnIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {t("Usage data")}
      </h2>
      <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
        {status.outdated ? `${t("What is sent has changed a little, so Plural asks again.")} ` : null}
        {t(USAGE_TEXT.what)} <span className="text-foreground">{t(USAGE_TEXT.never)}</span> {t("Turn it off any time in Settings → Privacy.")}
      </p>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="me-auto text-start text-2xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={() => void shell().openUrl(PRIVACY_URL)}
        >
          {t("Privacy policy")}
        </button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(false)}>
          {t("Turn off")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void answer(true)}>
          {t("OK")}
        </Button>
      </div>
    </section>
  );
}
