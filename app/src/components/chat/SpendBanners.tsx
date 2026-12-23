// Notices above the prompt box before money or room runs out: the context filling up (at 80%
// and again at 95%, with a one-click compact for the host) and a session budget passed.
import { contextShare, type Command, type SessionState } from "@plural/client";
import { GaugeIcon, WalletIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { dollars } from "~/lib/pricing";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import { spend } from "./UsagePopover";

interface SpendBannersProps {
  state: SessionState;
  isHost: boolean;
  /** The context is being compacted right now. */
  compacting: boolean;
  budget: number | null;
  send: (command: Command) => void;
  onRaise: () => void;
}

export function SpendBanners({ state, isHost, compacting, budget, send, onRaise }: SpendBannersProps) {
  // A dismissed notice stays away until the next threshold.
  const [quiet, setQuiet] = useState<{ context: number; budget: number | null }>({ context: 0, budget: null });
  const context = state.context;
  const share = context !== null ? contextShare(context) : 0;
  const step = share >= 0.95 ? 2 : share >= 0.8 ? 1 : 0;
  // Emptied since: when it fills up again, that is news.
  if (step < quiet.context) setQuiet({ ...quiet, context: step });
  const totals = spend(state.usage);
  const overBudget = budget !== null && totals.anyPriced && totals.cost >= budget && quiet.budget !== budget;
  return (
    <>
      {step > quiet.context ? (
        <Notice
          icon={<GaugeIcon />}
          variant={step === 2 ? "error" : "warning"}
          title={t("The context is {share}% full", { share: Math.round(share * 100) })}
          detail={isHost ? t("Compacting now summarises the older turns, so the agent keeps room to work.") : t("The host can compact it to keep room for the agent.")}
          actions={
            <>
              {isHost ? (
                <Button size="xs" variant={step === 2 ? "default" : "outline"} disabled={compacting} onClick={() => send({ type: "context.compact" })} title={state.run !== null ? t("The agent compacts before its next step") : undefined}>
                  {t("Compact")}
                </Button>
              ) : null}
              <Button size="xs" variant="ghost-muted" onClick={() => setQuiet((current) => ({ ...current, context: step }))}>
                {t("Not now")}
              </Button>
            </>
          }
        />
      ) : null}
      {overBudget ? (
        <Notice
          icon={<WalletIcon />}
          variant="warning"
          title={t("This session passed its {budget} budget", { budget: dollars(budget) })}
          detail={t("About {cost} so far, an estimate from list prices.", { cost: dollars(totals.cost) })}
          actions={
            <>
              <Button size="xs" variant="outline" onClick={onRaise}>
                {t("Change budget")}
              </Button>
              <Button size="xs" variant="ghost-muted" onClick={() => setQuiet((current) => ({ ...current, budget }))}>
                {t("Dismiss")}
              </Button>
            </>
          }
        />
      ) : null}
    </>
  );
}

function Notice({ icon, variant, title, detail, actions }: { icon: React.ReactNode; variant: "warning" | "error"; title: string; detail: string; actions: React.ReactNode }) {
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable" variant={variant}>
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon className={variant === "error" ? "text-destructive-foreground" : "text-warning-foreground"}>{icon}</ComposerBanner.Icon>
          <ComposerBanner.Content className="flex-col items-start gap-0 py-0.5">
            <span className="text-foreground">{title}</span>
            <span className="text-muted-foreground">{detail}</span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>{actions}</ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
