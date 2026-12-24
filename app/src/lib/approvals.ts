// What a person must know before they allow a call, the same wherever they answer it.
import type { ApprovalView } from "@plural/client";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";

/** `told` picks among the engine's own warnings, which it is given as the engine wrote them. */
export function warningsOf(approval: ApprovalView, told: (warning: string) => boolean = () => true): string[] {
  return [...(approval.folder?.broad ? [t("This is your whole disk or home folder, not a project.")] : []), ...approval.warnings.filter(told).map(heard)];
}
