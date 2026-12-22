// A team's first steps in Plural, on the start screen. Each step is ticked from what the hub
// already holds, so the list shows real progress, never a tour; it goes once closed.
import { CheckIcon, CompassIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { HubChannel, OrganizationView } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { hub, type Organized } from "~/state/hub";
import type { HubAsk } from "../HubDialogs";

const HIDDEN = "plural.teamStart.hidden.";

const FRESH_MS = 14 * 24 * 60 * 60 * 1000;

/** Shown to who runs a new team: its owners and admins, in its first two weeks, until closed. */
export const teamStartShown = (view: OrganizationView): boolean =>
  (view.me.role === "owner" || view.me.role === "admin") &&
  Date.now() - new Date(view.organization.created_at).getTime() < FRESH_MS &&
  localStorage.getItem(HIDDEN + view.organization.id) !== "1";

interface Step {
  id: string;
  title: string;
  note: string;
  done: boolean;
  act: (() => void) | null;
}

/** What the steps need beyond the organization's channels, people and rooms. */
function useExtras(organization: string, channels: readonly HubChannel[], tick: unknown): { pages: number; plural: boolean } | null {
  const [found, setFound] = useState<{ pages: number; plural: boolean } | null>(null);
  const ids = channels.map((channel) => channel.id).join(",");
  useEffect(() => {
    let alive = true;
    const found = hub();
    const scopes = [{ organization }, ...ids.split(",").filter(Boolean).map((channel) => ({ channel }))];
    void Promise.all([
      Promise.all(scopes.map((scope) => found.context(scope).catch(() => []))),
      found.orgAssistant(organization).catch(() => null),
    ]).then(([pages, assistant]) => {
      if (alive) setFound({ pages: pages.reduce((sum, items) => sum + items.length, 0), plural: assistant !== null && assistant.enabled !== false && assistant.has_key });
    });
    return () => {
      alive = false;
    };
  }, [organization, ids, tick]);
  return found;
}

export function TeamStart({ organization, name, organized, onAsk, onContext, onLearn, onClose }: {
  organization: string;
  name: string;
  organized: Organized;
  onAsk: (ask: HubAsk) => void;
  onContext: () => void;
  /** Opens the chapters about a team and its plan. */
  onLearn: () => void;
  onClose: () => void;
}) {
  const extras = useExtras(organization, organized.channels, organized);
  if (extras === null) return null;
  const first = organized.channels[0];
  const steps: Step[] = [
    {
      id: "channel",
      title: "A channel to talk in",
      note: "Where the team writes, shares sessions and asks @Plural",
      done: organized.channels.length > 0,
      act: () => onAsk({ kind: "channel", organization }),
    },
    {
      id: "invite",
      title: "Bring in your team",
      note: "They bring their own agents and join your sessions",
      done: organized.members.length > 1,
      act: () => onAsk({ kind: "invite", organization }),
    },
    {
      id: "share",
      title: "Share a session in a channel",
      note: "The team sees it live and can step in",
      done: Object.values(organized.rooms).some((rooms) => rooms.length > 0),
      act: first ? () => onAsk({ kind: "share", channel: first.id, organizationName: name }) : null,
    },
    {
      id: "context",
      title: "Write down how things work",
      note: "Every session's agent reads the team's pages",
      done: extras.pages > 0,
      act: onContext,
    },
    {
      id: "plural",
      title: "Turn on @Plural in the chat",
      note: "It answers from the chat, the pages and the connectors",
      done: extras.plural,
      act: () => onAsk({ kind: "assistant", organization, may: true }),
    },
  ];
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  const close = () => {
    localStorage.setItem(HIDDEN + organization, "1");
    onClose();
  };
  return (
    <section aria-label={t("Get the team going")} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <p className="text-xs font-medium text-foreground/70">
          {t("Get the team going")} · <span className="tabular-nums">{t("{done} of {all}", { done, all: steps.length })}</span>
        </p>
        <button type="button" aria-label={t("Hide")} onClick={close} className="no-drag rounded-md p-0.5 text-muted-foreground transition hover:bg-foreground/8 hover:text-foreground">
          <XIcon className="size-3.5" />
        </button>
      </div>
      <div className="overflow-hidden rounded-2xl bg-card/70 ring-1 ring-foreground/10 shadow-[inset_0_1px_1px_rgb(255_255_255/8%),0_20px_50px_-20px_rgb(0_0_0/60%)] backdrop-blur-xl">
        <div className="h-1 bg-foreground/8" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
          <div className="h-full bg-primary transition-[width] duration-500" style={{ width: `${(done / steps.length) * 100}%` }} />
        </div>
        {next === undefined ? (
          <div className="flex items-center gap-3 px-3 py-3">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
              <CheckIcon className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{t("The team is set up")}</span>
              <span className="block text-2xs text-muted-foreground">{t("Mention @Plural in a channel to try it")}</span>
            </span>
          </div>
        ) : (
          <ol className="flex flex-col divide-y divide-foreground/8">
            {steps.map((step, index) => {
              const current = step === next;
              const Row = step.act !== null && !step.done ? "button" : "div";
              return (
                <li key={step.id}>
                  <Row
                    {...(Row === "button" ? { type: "button" as const, onClick: step.act! } : {})}
                    className={cn("no-drag flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left", Row === "button" && "transition hover:bg-accent/60")}
                  >
                    <span
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-full text-2xs font-semibold tabular-nums",
                        step.done ? "bg-success/15 text-success" : current ? "bg-primary text-primary-foreground" : "ring-1 ring-foreground/20 text-muted-foreground",
                      )}
                    >
                      {step.done ? <CheckIcon className="size-3" /> : index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block truncate text-sm", step.done ? "text-muted-foreground line-through decoration-foreground/30" : "font-medium")}>{t(step.title)}</span>
                      {current ? <span className="block text-2xs text-muted-foreground text-pretty">{t(step.note)}</span> : null}
                    </span>
                  </Row>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <button type="button" onClick={onLearn} className="no-drag flex items-center gap-2 self-start rounded-lg px-1 py-1 text-xs text-foreground/75 underline-offset-4 transition hover:text-foreground hover:underline">
        <CompassIcon className="size-3.5" /> {t("How a team and its plan work")}
      </button>
    </section>
  );
}
