// A phone or tablet that is not signed in: nothing is installed or set up here, so there is one thing to do.
import { t } from "~/i18n";
import { LogoMark } from "./LogoMark";
import { AccountCard } from "./setup/AccountCard";
import { Button } from "./ui/button";
import type { Account } from "~/platform";

export function PhoneSignIn({ account, onChanged, onJoin }: { account: Account | null; onChanged: () => Promise<void>; onJoin: () => void }) {
  return (
    <div className="onboarding-stage flex h-full flex-col overflow-y-auto">
      <div className="m-auto flex w-full max-w-sm flex-col items-center gap-7 px-6 py-10 text-center">
        <LogoMark className="size-20 text-foreground" />
        <div className="space-y-3">
          <h1 className="text-3xl leading-[1.1] font-bold text-balance">{t("Your team and its agents, in your pocket")}</h1>
          <p className="text-base leading-relaxed text-pretty text-muted-foreground">{t("Your organizations, channels and sessions, wherever you are.")}</p>
        </div>
        <div className="flex w-full flex-col gap-3">
          <AccountCard account={account} onChanged={onChanged} />
          {/* No answer from the accounts service: say so, rather than leave a button that goes nowhere. */}
          {account === null ? (
            <p role="alert" className="text-xs text-warning-foreground">
              {t("Plural accounts cannot be reached right now.")}{" "}
              <button type="button" className="underline" onClick={() => void onChanged()}>
                {t("Try again")}
              </button>
            </p>
          ) : null}
          <Button size="lg" variant="ghost-muted" className="h-11 w-full" onClick={onJoin}>
            {t("I only have a link to join")}
          </Button>
        </div>
      </div>
    </div>
  );
}
