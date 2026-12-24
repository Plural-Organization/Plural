// How the pull request of a session's task stands (ADR 0058): its checks, and the remarks nobody resolved. A remark
// goes to the agent only when the person says so.
import type { PullRemark, PullStanding } from "@plural/client";
import { CircleCheckIcon, CircleDotIcon, CircleXIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { setPreferences, usePreferences } from "~/state/preferences";
import { givenRemarks, giveRemark } from "~/state/givenRemarks";
import { remarkPrompt } from "~/state/taskFollow";
import { usePulls } from "~/state/useTaskFollow";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";

export function PullBar({ room, running, onAsk }: { room: string; running: boolean; onAsk: (text: string) => void }) {
  const pull = usePulls()[room];
  const { fixChecks } = usePreferences();
  return pull === undefined ? null : <PullView pull={pull} running={running} fixes={fixChecks} onFixes={(fixChecks) => setPreferences({ fixChecks })} onAsk={onAsk} />;
}

export function checksText({ state, checks, failed }: Pick<PullStanding, "state" | "checks" | "failed">): string {
  if (state === "merged") return t("Merged");
  if (state === "closed") return t("Closed without a merge");
  if (checks === "failed") return t("Failed: {checks}", { checks: failed.map((check) => check.name).join(", ") });
  return checks === "running" ? t("Checks are running") : checks === "passed" ? t("Checks passed") : t("No checks");
}

export function PullView({ pull, running, fixes, onFixes, onAsk }: { pull: PullStanding; running: boolean; fixes: boolean; onFixes: (on: boolean) => void; onAsk: (text: string) => void }) {
  const [asked, setAsked] = useState<ReadonlySet<string>>(givenRemarks);
  const ask = (remark: PullRemark) => {
    setAsked(giveRemark(remark.url));
    onAsk(remarkPrompt(remark));
  };
  const Mark = pull.checks === "failed" ? CircleXIcon : pull.checks === "passed" ? CircleCheckIcon : CircleDotIcon;
  return (
    <div className="mt-2 flex flex-col gap-2 border-t pt-2 text-xs">
      <p className="flex min-w-0 items-center gap-1.5">
        <Mark aria-hidden className={pull.checks === "failed" ? "size-3.5 shrink-0 text-destructive-foreground" : pull.checks === "passed" ? "size-3.5 shrink-0 text-success-foreground" : "size-3.5 shrink-0 text-muted-foreground"} />
        <span className="min-w-0 flex-1 truncate" title={checksText(pull)}>{checksText(pull)}</span>
        <a href={pull.url} target="_blank" rel="noopener noreferrer" className="flex shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground">
          PR {pull.number} <ExternalLinkIcon aria-hidden className="size-3" />
        </a>
      </p>
      {pull.remarks.map((remark) => (
        <article key={remark.id} className="rounded-lg border bg-background p-2">
          <p className="truncate text-2xs text-muted-foreground">
            {remark.author}
            {remark.path === null ? null : <span className="font-mono">{` ${remark.path}${remark.line === null ? "" : `:${remark.line}`}`}</span>}
          </p>
          <p className="mt-1 line-clamp-6 break-words whitespace-pre-wrap">{remark.text}</p>
          <div className="mt-1.5 flex gap-1.5">
            <Button size="xs" variant="outline" disabled={running || asked.has(remark.url)} title={running ? t("Wait for the agent to finish") : undefined} onClick={() => ask(remark)}>
              {asked.has(remark.url) ? t("Given to the agent") : t("Let the agent do it")}
            </Button>
            <Button size="xs" variant="ghost" render={<a href={remark.url} target="_blank" rel="noopener noreferrer" />}>{t("Answer on GitHub")}</Button>
          </div>
        </article>
      ))}
      {pull.state === "open" ? (
        <div className="flex items-center gap-2 text-2xs text-muted-foreground">
          <span className="min-w-0 flex-1 text-pretty">{t("Repair failed checks without asking")}</span>
          <Switch on={fixes} disabled={false} label={t("Repair failed checks without asking")} onChange={onFixes} />
        </div>
      ) : null}
    </div>
  );
}
