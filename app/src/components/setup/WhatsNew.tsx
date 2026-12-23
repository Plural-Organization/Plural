// What came with this version, shown once to someone who used Plural before it.
import { CreditCardIcon, HashIcon, LinkIcon, LockIcon, TerminalIcon } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

function Feature({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card max-sm:flex-row">
      <div aria-hidden className="flex h-32 shrink-0 items-center justify-center border-b bg-foreground/[0.04] px-4 max-sm:h-auto max-sm:w-24 max-sm:border-e max-sm:border-b-0 max-sm:px-2">{children}</div>
      <div className="flex min-w-0 flex-col gap-1.5 p-4">
        <h3 className="text-[15px] leading-snug font-semibold text-balance">{title}</h3>
        <p className="text-sm leading-relaxed text-pretty text-muted-foreground">{text}</p>
      </div>
    </li>
  );
}

export function WhatsNew({ onTry, onClose }: { onTry: () => void; onClose: () => void }) {
  // A page in a browser has no terminal.
  const desktop = shell().can.terminal;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold tracking-tight">{t("What is new in Plural")}</DialogTitle>
          <DialogDescription>{t("Each of these has a short lesson.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className={cn("grid gap-3", desktop ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
            {desktop ? <Feature title={t("A terminal only you see")} text={t("Beside the chat, in the folder of the session. Nobody else in the session gets to it.")}>
              <span className="flex w-full max-w-44 flex-col gap-1.5 rounded-xl border bg-popover p-3 font-mono text-xs shadow-sm max-sm:w-auto max-sm:border-0 max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none">
                <span className="flex items-center justify-between"><TerminalIcon className="size-4 max-sm:size-6" /> <LockIcon className="size-3.5 text-muted-foreground max-sm:hidden" /></span>
                <span className="max-sm:hidden">$ npm test</span>
                <span className="text-success-foreground max-sm:hidden">✓ 24 passed</span>
              </span>
            </Feature> : null}
            <Feature title={t("Links to sessions and organizations")} text={t("One link opens the right place in Plural, or in the browser where Plural is not installed.")}>
              <span className="flex items-center gap-2 rounded-xl border bg-popover px-3 py-2.5 text-sm font-medium shadow-sm max-sm:border-0 max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none">
                <LinkIcon className="size-4 max-sm:size-6" /> <span className="flex items-center max-sm:hidden"><HashIcon className="size-3.5 text-muted-foreground" />backend</span>
              </span>
            </Feature>
            <Feature title={t("All plans in one place")} text={t("Who pays for which organization, how much and for whom: Settings, under Plans.")}>
              <span className="flex w-full max-w-44 flex-col gap-2 rounded-xl border bg-popover p-3 text-xs shadow-sm max-sm:w-auto max-sm:border-0 max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none">
                <CreditCardIcon className="size-4 max-sm:size-6" />
                <span className="flex items-center gap-2 max-sm:hidden"><span className="size-4 rounded-md bg-foreground" /> <span className="h-1.5 flex-1 rounded-full bg-foreground/20" /> <b>Team</b></span>
                <span className="flex items-center gap-2 max-sm:hidden"><span className="size-4 rounded-md bg-foreground/40" /> <span className="h-1.5 flex-1 rounded-full bg-foreground/20" /> <b>{t("Free")}</b></span>
              </span>
            </Feature>
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("Not now")}</Button>
          <Button data-slot="dialog-action" onClick={onTry}>{t("Show me")}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
