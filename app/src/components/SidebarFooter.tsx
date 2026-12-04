// Who is signed in, and the way to the settings, at the foot of either sidebar.
import { Settings2Icon } from "lucide-react";
import { t } from "~/i18n";
import type { Account } from "~/platform";
import { MyAvatar } from "./MyAvatar";
import { Button } from "./ui/button";

export function SidebarFooter({ account, name, onSettings }: { account: Account | null; name: string; onSettings: (section?: "account") => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-t border-sidebar-border p-2">
      <button
        type="button"
        onClick={() => onSettings("account")}
        className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-[var(--control-radius)] px-2 text-left hover:bg-sidebar-row-hover"
      >
        <MyAvatar seed={account?.email ?? name ?? "?"} className="size-6" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-tight">{account?.linked ? (account.email ?? name) : name}</span>
          <span className="block truncate text-2xs leading-tight text-sidebar-muted-foreground">{account?.linked ? t("Plural account") : t("Sign in")}</span>
        </span>
      </button>
      <Button size="icon-sm" variant="ghost" title="Settings" onClick={() => onSettings()}>
        <Settings2Icon />
      </Button>
    </div>
  );
}
