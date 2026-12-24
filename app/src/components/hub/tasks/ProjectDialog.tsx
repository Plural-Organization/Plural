// What a channel's tasks are for and where their code is (ADR 0057): its goal and its repositories.
import type { HubChannel, ProjectRepo } from "@plural/client";
import { GitBranchIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { repoId } from "~/lib/tasks";
import { hub } from "~/state/hub";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { taskProblem } from "./parts";

export function ProjectDialog({ channel, onSaved, onClose }: { channel: HubChannel; onSaved: () => void; onClose: () => void }) {
  const [goal, setGoal] = useState(channel.goal ?? "");
  const [repos, setRepos] = useState<ProjectRepo[]>(() => [...(channel.repos ?? [])]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  /** The list with what was typed in it, or null when that is not a repository. */
  const withTyped = (): ProjectRepo[] | null => {
    if (typed.trim() === "") return repos;
    const id = repoId(typed);
    if (id === null) {
      setProblem(t("That is not a repository's address. Try github.com/team/project."));
      return null;
    }
    return repos.some((repo) => repo.id === id) ? repos : [...repos, { id, base: null }];
  };
  const add = () => {
    setProblem(null);
    const next = withTyped();
    if (next === null) return;
    setRepos(next);
    setTyped("");
  };
  const save = async () => {
    if (busy) return;
    setProblem(null);
    const next = withTyped();
    if (next === null) return;
    setBusy(true);
    try {
      await hub().updateChannel(channel.organization_id, channel.id, { goal: goal.trim() || null, repos: next.map((repo) => ({ id: repo.id, base: repo.base?.trim() || null })) });
      onSaved();
      onClose();
    } catch (error) {
      setProblem(taskProblem(error));
      setBusy(false);
    }
  };

  const field = "flex flex-col gap-1.5 text-xs font-medium";
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Goal and repositories")}</DialogTitle>
          <DialogDescription>{t("Everyone in the organization sees them above the tasks of #{channel}.", { channel: channel.name })}</DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogPanel>
            <label className={field}>
              {t("Goal of the channel")}
              <Textarea rows={2} maxLength={500} value={goal} onChange={(event) => setGoal(event.currentTarget.value)} className="font-normal" />
            </label>
            <div className={field}>
              {t("Repositories")}
              {repos.length > 0 ? (
                <ul className="flex flex-col divide-y rounded-lg border">
                  {repos.map((repo, at) => (
                    <li key={repo.id} className="flex items-center gap-2 py-1.5 ps-3 pe-1.5">
                      <span className="min-w-0 flex-1 truncate font-mono text-xs font-normal" title={repo.id}>{repo.id}</span>
                      <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="w-28 shrink-0 font-normal">
                        <Input size="sm" aria-label={t("Base branch of {repository}", { repository: repo.id })} placeholder={t("main one")} maxLength={200} value={repo.base ?? ""} onChange={(event) => { const base = event.currentTarget.value; setRepos((list) => list.map((item, index) => (index === at ? { ...item, base } : item))); }} />
                      </span>
                      <Button type="button" size="icon-xs" variant="ghost" aria-label={t("Take {repository} off", { repository: repo.id })} title={t("Take {repository} off", { repository: repo.id })} onClick={() => setRepos((list) => list.filter((item) => item.id !== repo.id))}>
                        <XIcon />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex gap-2 font-normal">
                <Input
                  aria-label={t("Address of a repository")}
                  placeholder="github.com/team/project"
                  value={typed}
                  onChange={(event) => setTyped(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing || typed.trim() === "") return;
                    event.preventDefault();
                    add();
                  }}
                />
                <Button type="button" variant="outline" disabled={typed.trim() === ""} onClick={add}>
                  <PlusIcon /> {t("Add")}
                </Button>
              </div>
              <p className="font-normal text-muted-foreground">{t("A task starts from the branch named here, or from the repository's main one.")}</p>
            </div>
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Spinner size="sm" /> : null}
              {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
