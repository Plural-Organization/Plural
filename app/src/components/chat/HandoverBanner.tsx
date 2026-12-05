// What the host sees while it has offered its seat: who it waits for, and a way to take the offer back.
import type { Command, HandoverView } from "@plural/client";
import { ArrowLeftRightIcon } from "lucide-react";
import { t } from "~/i18n";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { ComposerBanner } from "./ComposerBanner";

export function HandoverBanner({ offer, send }: { offer: HandoverView; send: (command: Command) => void }) {
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable" variant="warning">
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon className="text-warning-foreground">{offer.accepted ? <Spinner size="sm" tone="muted" /> : <ArrowLeftRightIcon />}</ComposerBanner.Icon>
          <ComposerBanner.Content className="flex-col items-start gap-0 py-0.5">
            <span className="text-foreground">{offer.accepted ? t("{name} is taking the host over", { name: offer.name }) : t("Waiting for {name} to take the host over", { name: offer.name })}</span>
            <span className="text-muted-foreground">
              {offer.accepted
                ? t("The session is moving to their computer. Nothing new starts here until it is done, and you stay in the room as a participant.")
                : t("They have to say yes on their computer. Until then nothing changes, and the offer lapses by itself after five minutes.")}
            </span>
          </ComposerBanner.Content>
          {offer.accepted ? null : (
            <ComposerBanner.Actions>
              <Button size="xs" variant="outline" onClick={() => send({ type: "host.handover_cancel" })}>
                {t("Cancel the offer")}
              </Button>
            </ComposerBanner.Actions>
          )}
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
