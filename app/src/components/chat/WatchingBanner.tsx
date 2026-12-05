// What a viewer sees: that they only watch, and the way to ask the host for the right to write. The box
// is closed to them, so asking cannot be a command typed into it.
import type { Command } from "@plural/client";
import { EyeIcon } from "lucide-react";
import { t } from "~/i18n";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";

export function WatchingBanner({ asked, online, send }: { asked: boolean; online: boolean; send: (command: Command) => void }) {
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable">
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon>
            <EyeIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>{asked ? t("Waiting for the host to let you write.") : t("You are watching. The host decides who writes.")}</ComposerBanner.Content>
          {asked ? null : (
            <ComposerBanner.Actions>
              <Button size="xs" variant="outline" disabled={!online} onClick={() => send({ type: "access.request", note: null })}>
                {t("Ask to write")}
              </Button>
            </ComposerBanner.Actions>
          )}
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
