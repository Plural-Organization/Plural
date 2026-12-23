// Who is signed in, and the way to the settings: a card at the foot of the whole left column.
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { Account } from "~/platform";
import { unknownYet } from "~/state/setup";
import { MyAvatar } from "./MyAvatar";
import { SettingsButton } from "./SettingsButton";

export function SidebarFooter({ account, connecting, name, onSettings }: { account: Account | null; connecting: boolean; name: string; onSettings: (section?: "account" | "about") => void }) {
  return (
    // Over both columns, as wide as them and never wider for a long address. `no-drag`: the rail
    // beneath moves the window, and would take the clicks.
    <div className="no-drag absolute inset-x-0 bottom-0 z-30 p-2">
      <div className="flex items-center gap-1 rounded-xl border border-sidebar-border bg-[color-mix(in_oklab,var(--sidebar-foreground)_5%,var(--sidebar))] p-1.5">
        <button type="button" onClick={() => onSettings("account")} className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 text-left hover:bg-foreground/8">
          <span className="relative shrink-0">
            <MyAvatar seed={account?.email ?? name ?? "?"} className="block size-8" />
            <span aria-hidden className={cn("absolute -end-0.5 -bottom-0.5 size-3 rounded-full border-2 border-sidebar", account?.linked ? "bg-success" : "bg-muted-foreground")} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm leading-tight font-semibold">{account?.linked ? (account.email ?? name) : name}</span>
            <span className="block truncate text-2xs leading-tight text-sidebar-muted-foreground">{account === null ? t(unknownYet(connecting)) : account.linked ? t("Plural account") : t("Sign in")}</span>
          </span>
        </button>
        <SettingsButton onOpen={(section) => onSettings(section === "about" ? "about" : undefined)} />
      </div>
    </div>
  );
}
