// What a person must know before they allow a call, the same wherever they answer it.
import type { ApprovalView } from "@plural/client";
import { t } from "~/i18n";

export function warningsOf(approval: ApprovalView): string[] {
  return [...(approval.folder?.broad ? [t("This is your whole disk or home folder, not a project.")] : []), ...approval.warnings.map((warning) => t(warning))];
}
