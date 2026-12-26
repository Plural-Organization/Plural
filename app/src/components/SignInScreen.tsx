// A browser that is not signed in: nothing has to be installed to be with one's team, so there is one thing to do.
import { t } from "~/i18n";
import { handheld } from "~/lib/device";
import { LogoMark } from "./LogoMark";
import { AccountCard } from "./setup/AccountCard";
import { Button } from "./ui/button";
import type { Account } from "~/platform";

export function SignInScreen({ account, onChanged, onJoin }: { account: Account | null; onChanged: () => Promise<void>; onJoin: () => void }) {
  const phone = handheld();
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="m-auto flex w-full max-w-sm flex-col items-center gap-7 px-6 py-10 text-center">
        <LogoMark className="size-20 text-foreground" />
        <div className="space-y-3">
          <h1 className="text-3xl leading-[1.1] font-bold text-balance">{phone ? t("Your team and its agents, in your pocket") : t("Your team and its agents, in one place")}</h1>
          <p className="text-base leading-relaxed text-pretty text-muted-foreground">{phone ? t("Your organizations, channels and sessions, wherever you are.") : t("Sign in to open your channels. There is nothing to install.")}</p>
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
