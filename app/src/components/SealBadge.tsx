// Whether the relay can read this session (ADR 0037), because of whom, and the code people compare to
// know that they talk to the host's own computer.
import { Popover } from "@base-ui/react/popover";
import { LockIcon, LockOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { hostCode, label, roomSeal, type SessionState } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";

/** The code of a host's key, in groups to read aloud. */
function HostCode({ hostKey }: { hostKey: string }) {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void hostCode(hostKey).then((found) => current && setCode(found));
    return () => {
      current = false;
    };
  }, [hostKey]);
  return <p className="min-h-6 font-mono text-base tracking-wide text-foreground select-text tabular-nums">{code}</p>;
}

/** The code for the host, who reads it out. Alone there is nobody to compare it with, yet someone at the
 * door may ask for it (NewHostDialog), so it stays a press away. */
function OwnCode({ hostKey, alone }: { hostKey: string; alone: boolean }) {
  const [shown, setShown] = useState(false);
  if (alone && !shown) {
    return (
      <>
        <p>{t("You are alone here, so there is nobody to compare the code with.")}</p>
        <Button size="xs" variant="outline" className="mt-2" onClick={() => setShown(true)}>
          {t("Show my code")}
        </Button>
      </>
    );
  }
  return (
    <>
      <p className="font-medium text-foreground">{t("Your code")}</p>
      <HostCode hostKey={hostKey} />
      <p>{t("Read it out to your guest, in a call for example. Under the lock they must see the same one: then they are connected to your computer and nobody stands in between.")}</p>
    </>
  );
}

export function SealBadge({ state, hostKey, meId, host }: { state: SessionState; hostKey: string | null; meId: string | null; host: boolean }) {
  const { sealed, open } = roomSeal(state, hostKey);
  const others = open.filter((person) => person.id !== meId).map((person) => label(state, person));
  const alone = !Object.values(state.participants).some((person) => person.connected && person.id !== meId);
  const title = sealed ? t("The relay cannot read this session") : t("The relay can read this session");
  const Icon = sealed ? LockIcon : LockOpenIcon;
  return (
    <Popover.Root>
      <Popover.Trigger render={<Button size="icon-xs" variant="ghost-muted" className={cn("shrink-0", !sealed && "text-warning-foreground")} />} title={title} aria-label={title}>
        <Icon />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={8} className="z-[130]">
          <Popover.Popup className="dropdown-glass flex w-80 max-w-[calc(100vw-1rem)] origin-(--transform-origin) flex-col gap-2.5 rounded-xl p-3 text-xs leading-relaxed text-muted-foreground shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] outline-none transition-[opacity,scale] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
            <Popover.Title className="flex items-center gap-2 text-sm font-medium text-foreground">
              <Icon className={cn("size-4 shrink-0", !sealed && "text-warning-foreground")} /> {title}
            </Popover.Title>
            {sealed ? (
              <p>
                {host
                  ? t("Everything is encrypted between each person and your computer. The relay still sees who connects and when, and any preview you share.")
                  : t("Everything is encrypted between each person and the host's computer. The relay still sees who connects and when, and any preview the host shares.")}
              </p>
            ) : null}
            {hostKey === null ? <p>{t("You joined without the host's key. Update Plural and ask the host for a new link.")}</p> : null}
            {others.length > 0 ? <p>{t("Not encrypted for: {names}. The host sends them everything in plain text. They need the latest Plural and a new link.", { names: others.join(", ") })}</p> : null}
            {hostKey !== null ? (
              <div className="border-t pt-2.5">
                {host ? (
                  <OwnCode hostKey={hostKey} alone={alone} />
                ) : (
                  <>
                    <p className="font-medium text-foreground">{t("The host's code")}</p>
                    <HostCode hostKey={hostKey} />
                    <p>{t("Compare it with the host aloud. If you both see the same one, this is their computer and nobody stands in between.")}</p>
                  </>
                )}
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Asked when a computer with another key answers for a session: only the person can find out whether it is the host's. */
export function NewHostDialog({ hostKey, open, onClose, onTrust, onLeave }: { hostKey: string; open: boolean; onClose: () => void; onTrust: (() => void) | null; onLeave: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Another computer answers for this session")}</DialogTitle>
          <DialogDescription>{t("Nothing was sent to it. The host may have moved to a new computer or installed Plural again. It can also be someone posing as the host.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">{t("The code of this computer")}</p>
          <HostCode hostKey={hostKey} />
          <p>{t("Ask the host for the code under the lock in their session, by phone or in person. Connect only if it is the same.")}</p>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onLeave}>
            {t("Leave the session")}
          </Button>
          {onTrust !== null ? <Button onClick={onTrust}>{t("The code is the same")}</Button> : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
