// Asking the hub about an organization's invite, and what a refusal means for the person.
import { t } from "~/i18n";
import { reason } from "~/platform";
import { isCode } from "./hub";

/** Why an invite was not accepted, and what the person can do about it. */
export function whyNotJoined(error: unknown): string {
  if (isCode(error, "invalid_invite")) return t("This invite has expired or was used up. Ask for a new link.");
  if (isCode(error, "contributor_limit")) return t("All places for members in this organization are taken. Ask whoever invited you for a guest link, or for one more place.");
  return t(reason(error));
}

const AGAIN_MS = 10_000;

/** Asks until it is answered: by itself, and at once when the window or the network is back. `failed` says whether to go on. */
export function untilAnswered<T>(ask: () => Promise<T>, answered: (value: T) => void, failed: (error: unknown) => boolean, page: Pick<Window, "addEventListener" | "removeEventListener">): () => void {
  let live = true;
  let asking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    live = false;
    clearTimeout(timer);
    page.removeEventListener("focus", run);
    page.removeEventListener("online", run);
  };
  const run = () => {
    if (!live || asking) return;
    asking = true;
    clearTimeout(timer);
    ask()
      .then((value) => {
        if (!live) return;
        stop();
        answered(value);
      })
      .catch((error: unknown) => {
        if (!live) return;
        asking = false;
        if (failed(error)) timer = setTimeout(run, AGAIN_MS);
        else stop();
      });
  };
  page.addEventListener("focus", run);
  page.addEventListener("online", run);
  run();
  return stop;
}
