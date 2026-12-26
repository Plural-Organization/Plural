// Another agent's session a link asks to continue here: which one it is, then Continue. A web page may open such a
// link too, so nothing starts before the person presses. In a browser it is the way to the app, which has the session.
import type { ForeignSession } from "@plural/client";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { foreignAgent } from "~/lib/foreign-agents";
import { agoPhrase, reason, shell } from "~/platform";
import { untilAnswered } from "~/state/invite";
import { foreignOf } from "~/state/rooms";
import { OpenInApp } from "./OpenInApp";
import { ProviderLogo } from "./ProviderLogo";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Spinner } from "./ui/spinner";

export function ContinueDialog({ id, agent, onContinue, onClose }: {
  /** "claude-code:<id>" or "codex:<id>". */
  id: string;
  /** The agent it goes on with here, or null before one is chosen. */
  agent: string | null;
  onContinue: (item: ForeignSession) => void;
  onClose: () => void;
}) {
  const here = shell().can.imports;
  // Undefined while it is looked for, null when it is not on this computer.
  const [item, setItem] = useState<ForeignSession | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!here) return;
    // A link that started the app comes before the engine answers.
    return untilAnswered(
      () => foreignOf(id),
      (found) => {
        setItem(found);
        setProblem(null);
      },
      (error) => {
        setProblem(reason(error));
        return true;
      },
      window,
    );
  }, [id, here]);
  const missing = here && item === null;
  const source = foreignAgent(id.slice(0, id.indexOf(":")));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("Continue in Plural")}</DialogTitle>
          <DialogDescription>
            {!here
              ? t("This session is on your computer. The Plural app opens it there with its history.")
              : missing
                ? t("This computer has no such session, or its folder is gone. Open the link on the computer where you worked.")
                : t("The session opens here with its history. The original stays as it is.")}
          </DialogDescription>
        </DialogHeader>
        {missing ? null : (
          <DialogPanel>
            {!here ? (
              <OpenInApp join="" org="" session={id} />
            ) : item ? (
              <div className="flex items-center gap-3 rounded-xl border p-3">
                <ProviderLogo id={source.logo} label={source.name} size={28} />
                <div className="min-w-0">
                  <p className="line-clamp-2 text-sm font-medium">{item.title}</p>
                  <p className="truncate text-2xs text-muted-foreground" title={item.project.path}>
                    {source.name} · {item.folder} · {agoPhrase(item.updated_at)}
                  </p>
                  {agent === null ? null : <p className="truncate text-2xs text-muted-foreground">{t("continues with {agent}", { agent })}</p>}
                </div>
              </div>
            ) : problem !== null ? (
              <p role="alert" className="text-sm text-destructive-foreground">
                {problem}
              </p>
            ) : (
              <Spinner size="sm" />
            )}
          </DialogPanel>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {missing ? t("Close") : t("Not now")}
          </Button>
          {here && !missing ? (
            <Button disabled={!item} onClick={() => item && onContinue(item)}>
              {t("Continue")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
