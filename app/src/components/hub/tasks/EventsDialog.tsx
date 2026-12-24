// Which events on GitHub suggest tasks in a channel (ADR 0061). In the app on a computer GitHub is told through the
// person's own `gh`; where that cannot be, they get the address and the secret to set the webhook up by hand.
import type { HubChannel, TaskWatch, TaskWatchPut, WatchedEvents } from "@plural/client";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { lang, t } from "~/i18n";
import { copyText } from "~/lib/clipboard";
import { eventsOf, githubName, putOf, sameEvents, type Events } from "~/lib/taskEvents";
import { daemon, shell } from "~/platform";
import { hub } from "~/state/hub";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { ListSkeleton } from "../../ui/skeleton";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { ago } from "../ChannelBlock";
import { taskProblem } from "./parts";

type ByHand = NonNullable<WatchedEvents["hook"]>;
/** What is left to do on GitHub for a repository. */
type Left = { repo: string; hook: ByHand } | { repo: string; hook: null };

const onComputer = (): boolean => shell().kind === "desktop";

async function watch(channel: string, asked: TaskWatchPut): Promise<WatchedEvents> {
  if (onComputer()) return daemon().watchEvents(channel, asked);
  const saved = await hub().watchEvents(channel, asked);
  return { watch: saved.watch, hook: { ...saved.hook, page: `https://github.com/${githubName(asked.repo)}/settings/hooks/new` } };
}

async function unwatch(channel: string, id: string): Promise<boolean> {
  if (onComputer()) return (await daemon().unwatchEvents(channel, id)).disconnected;
  await hub().unwatchEvents(id);
  return false;
}

export function EventsDialog({ channel, onClose }: { channel: HubChannel; onClose: () => void }) {
  const repos = (channel.repos ?? []).map((repo) => repo.id).filter((id) => githubName(id) !== null);
  // undefined while asking; null from a hub that has no events yet.
  const [watches, setWatches] = useState<readonly TaskWatch[] | null | undefined>(undefined);
  const [chosen, setChosen] = useState<Record<string, Events>>({});
  const [left, setLeft] = useState<Left[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    hub().taskWatches(channel.id).then(
      (page) => current && setWatches(page === null ? null : page.items),
      (error: unknown) => current && setProblem(taskProblem(error)),
    );
    return () => {
      current = false;
    };
  }, [channel.id]);

  const kept = (repo: string) => watches?.find((item) => item.repo === repo);
  const wanted = (repo: string) => chosen[repo] ?? eventsOf(kept(repo));
  const change = (repo: string, to: Partial<Events>) => setChosen((all) => ({ ...all, [repo]: { ...wanted(repo), ...to } }));

  const save = async () => {
    if (busy || !watches) return;
    setBusy(true);
    setProblem(null);
    const todo: Left[] = [];
    let now = watches;
    try {
      for (const repo of repos) {
        const had = kept(repo);
        const events = wanted(repo);
        const put = putOf(repo, events, lang());
        // One GitHub has never sent anything for is connected again: the webhook may be missing there.
        if (sameEvents(events, eventsOf(had)) && had?.heard_at !== null) continue;
        const others = now.filter((item) => item.repo !== repo);
        if (put !== null) {
          const saved = await watch(channel.id, put);
          now = [...others, saved.watch];
          if (saved.hook !== null) todo.push({ repo, hook: saved.hook });
        } else if (had !== undefined) {
          if (!(await unwatch(channel.id, had.id)) && had.heard_at !== null) todo.push({ repo, hook: null });
          now = others;
        }
      }
      if (todo.length === 0) return onClose();
      setLeft(todo);
    } catch (error) {
      // What was saved before it stays saved, and is not sent again.
      setProblem(taskProblem(error));
      if (todo.length > 0) setLeft(todo);
    }
    setWatches(now);
    setBusy(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{left.length > 0 ? t("One step left on GitHub") : t("Tasks from events")}</DialogTitle>
          <DialogDescription>
            {left.length > 0 ? (onComputer() ? t("Plural could not do this with your sign-in to gh. Only an admin of the repository can.") : t("It takes an admin of the repository.")) : t("An event on GitHub suggests a task in #{channel}. No agent starts by itself: one does when somebody takes the task.", { channel: channel.name })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {left.length > 0 ? (
            left.map((item) => <OnGitHub key={item.repo} {...item} />)
          ) : watches === undefined ? (
            problem === null ? <ListSkeleton rows={3} /> : null
          ) : watches === null ? (
            <p className="text-sm text-muted-foreground">{t("This Plural server is too old for tasks from events.")}</p>
          ) : repos.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("Events come from GitHub only, and this channel has no repository there.")}</p>
          ) : (
            repos.map((repo) => <Repo key={repo} repo={repo} kept={kept(repo)} events={wanted(repo)} disabled={busy} onChange={(to) => change(repo, to)} />)
          )}
          {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter className="sm:items-center">
          {left.length > 0 ? (
            <Button onClick={onClose}>{t("Done")}</Button>
          ) : (
            <>
              {onComputer() && watches && repos.length > 0 ? <p className="me-auto text-xs text-muted-foreground">{t("Plural connects GitHub itself, with your sign-in to gh.")}</p> : null}
              <Button variant="ghost" disabled={busy} onClick={onClose}>
                {t("Cancel")}
              </Button>
              <Button disabled={busy || !watches || repos.length === 0} onClick={() => void save()}>
                {busy ? <Spinner size="sm" /> : null}
                {t("Save")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Event({ title, note, on, disabled, onChange, children }: { title: string; note: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void; children?: ReactNode }) {
  return (
    <div className="flex gap-4 border-t px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{note}</p>
        {children}
      </div>
      <Switch label={title} on={on} disabled={disabled} onChange={onChange} />
    </div>
  );
}

export function Repo({ repo, kept, events, disabled, onChange }: { repo: string; kept: TaskWatch | undefined; events: Events; disabled: boolean; onChange: (to: Partial<Events>) => void }) {
  const heard = kept === undefined ? t("events are off") : kept.heard_at === null ? t("nothing from GitHub yet") : t("last event {time}", { time: ago(kept.heard_at) });
  return (
    <section aria-label={repo} className="overflow-hidden rounded-xl border">
      <div className="flex items-center gap-3 bg-muted/40 px-4 py-2.5 text-xs">
        <h3 className="min-w-0 flex-1 truncate font-mono" title={repo}>{githubName(repo)}</h3>
        <span className="shrink-0 text-muted-foreground">{heard}</span>
      </div>
      <Event title={t("A check failed on the main branch")} note={t("One task per check until it is fixed. When it passes by itself, the suggestion goes away. GitHub Actions only.")} on={events.checks} disabled={disabled} onChange={(checks) => onChange({ checks })} />
      <Event title={t("A new issue")} note={t("The issue's text goes into the task when somebody from the team wrote it. From others, only the link.")} on={events.issues} disabled={disabled} onChange={(issues) => onChange({ issues })}>
        {events.issues ? (
          <label className="mt-2 flex items-center gap-2 text-xs">
            {t("Only with the label")}
            <span className="w-40">
              <Input size="sm" maxLength={50} placeholder={t("any")} disabled={disabled} value={events.label} onChange={(event) => onChange({ label: event.currentTarget.value })} />
            </span>
          </label>
        ) : null}
      </Event>
    </section>
  );
}

function Copied({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate font-mono text-xs">{secret ? "••••••••••••••••" : value}</p>
      </div>
      <Button size="sm" variant="outline" aria-label={`${t("Copy")}: ${label}`} onClick={() => void copyText(value).then(() => setCopied(true))}>
        {copied ? <CheckIcon /> : <CopyIcon />} {copied ? t("Copied") : t("Copy")}
      </Button>
    </div>
  );
}

/** The webhook as GitHub's own page asks for it, in that page's words. */
export function OnGitHub({ repo, hook }: Left) {
  const name = githubName(repo);
  return (
    <section aria-label={repo} className="flex flex-col gap-3 rounded-xl border p-4">
      <h3 className="truncate font-mono text-xs">{name}</h3>
      {hook === null ? (
        <p className="text-xs text-muted-foreground">{t("Its events suggest nothing any more. The webhook is still on GitHub and can be deleted there.")}</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t("Add a webhook on GitHub with these values.")}</p>
          <Copied label="Payload URL" value={hook.url} />
          <Copied label="Secret" value={hook.secret} secret />
          <p className="text-xs text-muted-foreground">{t("Content type: application/json. Events: Issues and Workflow runs.")}</p>
        </>
      )}
      <a href={hook?.page ?? `https://github.com/${name}/settings/hooks`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 self-start text-sm text-primary hover:underline">
        <ExternalLinkIcon className="size-4" /> {t("Open on GitHub")}
      </a>
    </section>
  );
}
