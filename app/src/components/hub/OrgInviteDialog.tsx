// An invite to an organization, opened from its link: where it leads, then Join. Signed out, the person signs in
// first and comes back to the same invite. Nothing joins before they press Join.
import { HubError, type InvitePreview } from "@plural/client";
import { useEffect, useState } from "react";
import { lang, t } from "~/i18n";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { OrgFace } from "../OrgRail";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";

export function OrgInviteDialog({ code, signedIn, name, onSignIn, onOpen, onClose }: {
  code: string;
  /** Signed in to Plural: only then may the hub be asked where the invite leads. */
  signedIn: boolean;
  /** The name to join under. */
  name: string;
  onSignIn: () => void;
  onOpen: (organization: string) => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    setProblem(null);
    hub()
      .previewInvite(code)
      .then((seen) => live && setPreview(seen))
      .catch((error: unknown) => live && setProblem(expired(error) ? t("This invite has expired or was used up. Ask for a new link.") : reason(error)));
    return () => {
      live = false;
    };
  }, [code, signedIn]);

  const join = async () => {
    if (preview === null) return;
    if (preview.member) return onOpen(preview.organization_id);
    setBusy(true);
    try {
      onOpen((await hub().acceptInvite(code, name)).organization.id);
    } catch (error) {
      setProblem(expired(error) ? t("This invite has expired or was used up. Ask for a new link.") : reason(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{preview === null ? t("You are invited to an organization") : t("You are invited to {organization}", { organization: preview.name })}</DialogTitle>
          <DialogDescription>{!signedIn ? t("Sign in to Plural to see the invite and join.") : preview?.member ? t("You are already in it.") : t("You join as a member: you see its channels and sessions, and can ask to write.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {problem !== null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {problem}
            </p>
          ) : signedIn && preview === null ? (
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
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("Not now")}
          </Button>
          {!signedIn ? (
            <Button onClick={onSignIn}>{t("Sign in")}</Button>
          ) : (
            <Button disabled={preview === null || busy} onClick={() => void join()}>
              {busy ? <Spinner size="xs" /> : null}
              {preview?.member ? t("Open") : t("Join")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function expired(error: unknown): boolean {
  return error instanceof HubError && error.code === "invalid_invite";
}
