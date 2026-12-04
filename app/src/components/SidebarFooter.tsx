// Who is signed in, and the way to the settings: a card at the foot of the whole left column.
import { Settings2Icon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { Account } from "~/platform";
import { MyAvatar } from "./MyAvatar";
import { Button } from "./ui/button";

export function SidebarFooter({ account, name, onSettings }: { account: Account | null; name: string; onSettings: (section?: "account") => void }) {
  return (
    // As wide as the column above it, never wider for a long address.
    <div className="w-0 min-w-full shrink-0 p-2">
      <div className="flex items-center gap-1 rounded-xl border border-sidebar-border bg-foreground/5 p-1.5">
        <button type="button" onClick={() => onSettings("account")} className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 text-left hover:bg-foreground/8">
          <span className="relative shrink-0">
            <MyAvatar seed={account?.email ?? name ?? "?"} className="block size-8" />
            <span aria-hidden className={cn("absolute -end-0.5 -bottom-0.5 size-3 rounded-full border-2 border-sidebar", account?.linked ? "bg-success" : "bg-muted-foreground")} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm leading-tight font-semibold">{account?.linked ? (account.email ?? name) : name}</span>
            <span className="block truncate text-2xs leading-tight text-sidebar-muted-foreground">{account?.linked ? t("Plural account") : t("Sign in")}</span>
          </span>
        </button>
        <Button size="icon-sm" variant="ghost" title="Settings" onClick={() => onSettings()}>
          <Settings2Icon />
        </Button>
      </div>
    </div>
  );
}
