// A team's first steps, in Settings → Learning. Each is ticked from what the hub already holds, so the list shows
// real progress, not what was clicked through.
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { HubChannel, OrganizationView } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { hub, useOrganization } from "~/state/hub";
import type { HubAsk } from "../HubDialogs";
import { OrgFace } from "../OrgRail";
import { Spinner } from "../ui/spinner";
import { Progress } from "./Learning";

/** Whether any of these has a page. Asked one by one, since the first page found is the answer. Null: none seen, and not all answered. */
export async function anyPage<S>(scopes: readonly S[], pages: (scope: S) => Promise<readonly unknown[]>): Promise<boolean | null> {
  let missed = false;
  for (const scope of scopes) {
    const found = await pages(scope).catch(() => null);
    if (found === null) missed = true;
    else if (found.length > 0) return true;
  }
  return missed ? null : false;
}

const AGAIN_MS = 60_000;

/** What the steps need beyond the organization's channels, people and rooms.
 * `tick` changes with every poll of the organization. The pages are not asked for again on it: writing one leaves this screen. */
function useExtras(organization: string, channels: readonly HubChannel[] | null, tick: unknown): { pages: boolean; plural: boolean } | null {
  const [pages, setPages] = useState<boolean | null>(null);
  const [again, setAgain] = useState(0);
  const [plural, setPlural] = useState<boolean | null>(null);
  const ids = channels?.map((channel) => channel.id).join(",") ?? null;
  useEffect(() => {
    if (ids === null) return;
    let alive = true;
    const scopes = [{ organization }, ...ids.split(",").filter(Boolean).map((channel) => ({ channel }))];
    let timer: ReturnType<typeof setTimeout> | undefined;
    void anyPage(scopes, (scope) => hub().context(scope)).then((found) => {
      if (!alive) return;
      setPages(found === true);
      if (found === null) timer = setTimeout(() => setAgain((count) => count + 1), AGAIN_MS);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [organization, ids, again]);
  useEffect(() => {
    if (plural === true) return;
    let alive = true;
    void hub()
      .orgAssistant(organization)
      .catch(() => null)
      .then((assistant) => alive && setPlural(assistant !== null && assistant.enabled !== false && assistant.has_key));
    return () => {
      alive = false;
    };
  }, [organization, tick]);
  return pages === null || plural === null ? null : { pages, plural };
}

export function TeamSteps({ view, onAsk, onContext }: { view: OrganizationView; onAsk: (ask: HubAsk) => void; onContext: () => void }) {
  const { id: organization, name, logo, banner_color } = view.organization;
  const { data: organized, error } = useOrganization(organization);
  const extras = useExtras(organization, organized?.channels ?? null, organized);
  const first = organized?.channels[0];
  const steps =
    organized === null || extras === null
      ? null
      : [
          { title: "A channel to talk in", note: "Where the team writes, shares sessions and asks @Plural", done: organized.channels.length > 0, act: () => onAsk({ kind: "channel", organization }) },
          { title: "Bring in your team", note: "They bring their own agents and join your sessions", done: organized.members.length > 1, act: () => onAsk({ kind: "invite", organization }) },
          { title: "Share a session in a channel", note: "The team sees it live and can step in", done: Object.values(organized.rooms).some((rooms) => rooms.length > 0), act: first ? () => onAsk({ kind: "share", channel: first.id, organizationName: name }) : null },
          { title: "Write down how things work", note: "Every session's agent reads the team's pages", done: extras.pages, act: onContext },
          { title: "Turn on @Plural in the chat", note: "It answers from the chat, the pages and the connectors", done: extras.plural, act: () => onAsk({ kind: "assistant", organization, may: true }) },
        ];
  if (steps === null && error !== null) return null;
  const done = steps?.filter((step) => step.done).length ?? 0;
  return (
    <section aria-label={t("First steps of {name}", { name })} className="flex min-w-0 flex-col rounded-2xl border bg-card">
      <div className="flex items-center gap-3 p-4">
        <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl text-sm font-semibold text-white" style={{ background: banner_color }}>
          <OrgFace name={name} logo={logo} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{t("First steps of {name}", { name })}</span>
          <span className="block text-xs text-muted-foreground">{steps !== null && done === steps.length ? t("The team is set up") : t("Ticked by themselves as you do them")}</span>
        </span>
        {steps === null ? <Spinner size="sm" tone="muted" /> : <span className="shrink-0 text-sm font-medium tabular-nums">{t("{done} of {all}", { done, all: steps.length })}</span>}
      </div>
      {steps === null ? null : (
        <>
          <Progress className="mx-4" done={done} all={steps.length} />
          <ol className="flex flex-col p-2">
            {steps.map((step) => {
              const open = !step.done && step.act !== null;
              const Line = open ? "button" : "div";
              return (
                <li key={step.title}>
                  <Line {...(open ? { type: "button" as const, onClick: step.act! } : {})} className={cn("flex w-full min-w-0 items-center gap-3 rounded-xl px-2 py-2 text-start", open && "transition-colors outline-none hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring")}>
                    <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full", step.done ? "bg-success/15 text-success-foreground" : "ring-1 ring-foreground/25 ring-inset")}>{step.done ? <CheckIcon className="size-3" aria-label={t("Done")} /> : null}</span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block text-sm", step.done ? "text-muted-foreground" : "font-medium")}>{t(step.title)}</span>
                      {step.done ? null : <span className="block text-xs text-pretty text-muted-foreground">{t(step.note)}</span>}
                    </span>
                    {open ? <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" /> : null}
                  </Line>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
