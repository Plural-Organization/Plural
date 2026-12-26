// An invite to an organization, opened from its link: where it leads, then Join. Signed out, the person signs in
// first and comes back to the same invite. Nothing joins before they press Join.
import type { InvitePreview } from "@plural/client";
import { CreditCardIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { lang, t } from "~/i18n";
import { reason } from "~/platform";
import { hub, isCode } from "~/state/hub";
import { untilAnswered, whyNotJoined } from "~/state/invite";
import { OrgFace } from "../OrgRail";
import { OpenInApp } from "../OpenInApp";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";

interface InviteState {
  preview: InvitePreview | null;
  problem: string | null;
  /** The invite itself no longer works; any other failure passes, and is asked about again. */
  over: boolean;
  busy: boolean;
  /** Joins, and gives the organization's id; one already in it is only told which it is. */
  join: () => Promise<string | null>;
}

/** An invite's code asked about and accepted. Asks nothing until it is known who the person is, or with no code. */
function useInvite(code: string, signedIn: boolean | null, name: string): InviteState {
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const failed = (error: unknown) => {
    setProblem(whyNotJoined(error));
    setOver(isCode(error, "invalid_invite"));
  };

  useEffect(() => {
    setPreview(null);
    setProblem(null);
    setOver(false);
    if (signedIn === null || code === "") return;
    return untilAnswered(
      () => hub().previewInvite(code),
      (seen) => {
        setPreview(seen);
        setProblem(null);
      },
      (error) => {
        // A hub before this one shows an invite only to who is signed in: they see it then.
        if (!signedIn && !isCode(error, "invalid_invite")) return false;
        failed(error);
        return !isCode(error, "invalid_invite");
      },
      window,
    );
  }, [code, signedIn]);

  const join = async () => {
    if (preview === null) return null;
    if (preview.member) return preview.organization_id;
    setBusy(true);
    try {
      return (await hub().acceptInvite(code, name)).organization.id;
    } catch (error) {
      failed(error);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { preview, problem, over, busy, join };
}

export function OrgInviteDialog({ code, signedIn, name, onSignIn, onOpen, onClose }: {
  code: string;
  /** Signed in to Plural: only then can they join. Null while the app is finding out. */
  signedIn: boolean | null;
  /** The name to join under. */
  name: string;
  onSignIn: () => void;
  onOpen: (organization: string) => void;
  /** `over` false: the invite was not answered, so it is kept and shown again when the page loads anew. */
  onClose: (over: boolean) => void;
}) {
  const { preview, problem, over, busy, join } = useInvite(code, signedIn, name);
  const enter = async () => {
    const organization = await join();
    if (organization !== null) onOpen(organization);
  };

  const close = () => onClose(problem === null || over);

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{preview === null ? t("You are invited to an organization") : t("You are invited to {organization}", { organization: preview.name })}</DialogTitle>
          <DialogDescription>{signedIn === false ? (preview === null ? t("Sign in to Plural to see the invite and join.") : t("Sign in to join. You will see its channels and sessions live, and can write in them.")) : preview?.member ? t("You are already in it.") : t("You will see its channels and sessions live, and can write in them.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {problem !== null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {problem}
            </p>
          ) : signedIn !== false && preview === null ? (
            <Spinner size="sm" />
          ) : preview !== null ? (
            <div className="flex items-center gap-3 rounded-xl border p-3">
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl text-base font-semibold text-white" style={{ background: preview.banner_color }}>
                <OrgFace name={preview.name} logo={preview.logo} />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{preview.name}</p>
                {preview.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{preview.description}</p> : null}
                <p className="text-2xs text-muted-foreground">{t("The link works until {date}", { date: new Date(preview.expires_at).toLocaleDateString(lang()) })}</p>
              </div>
            </div>
          ) : null}
          {signedIn === true && preview !== null && !preview.member ? <p className="text-sm text-muted-foreground">{t("You join as {name}.", { name })}</p> : null}
          <p className="flex gap-2.5 text-sm text-pretty text-muted-foreground">
            <CreditCardIcon aria-hidden className="mt-0.5 size-4 shrink-0" /> {t("You pay nothing. The owner of the organization pays for its members.")}
          </p>
          {over ? null : <OpenInApp join="" org={code} />}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t("Not now")}
          </Button>
          {signedIn === false ? (
            <Button disabled={over} onClick={onSignIn}>{t("Sign in")}</Button>
          ) : (
            <Button disabled={preview === null || busy} onClick={() => void enter()}>
              {busy ? <Spinner size="xs" /> : null}
              {preview?.member ? t("Open") : t("Join")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
