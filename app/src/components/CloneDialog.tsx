// Cloning a GitHub repository onto this computer to open it as a project: one of the person's own,
// listed by the `gh` CLI there, or any by its link or owner/name. The engine checks what was typed.
import { GitBranchIcon, LockIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { siGithub } from "simple-icons";
import type { ClonedFolder, GitHubRepos } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { daemon, reason } from "~/platform";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

/** GitHub's mark, sized by its parent like a lucide icon. */
export function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d={siGithub.path} />
    </svg>
  );
}

export function CloneDialog({ open, onClose, onCloned }: { open: boolean; onClose: () => void; onCloned: (cloned: ClonedFolder) => void }) {
  const [text, setText] = useState("");
  // undefined while asking; null from an engine too old to clone.
  const [listed, setListed] = useState<GitHubRepos | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setText("");
    setProblem(null);
    setListed(undefined);
    let current = true;
    daemon()
      .githubRepos()
      .then(
        (found) => {
          if (current) setListed(found);
        },
        (error: unknown) => {
          // No list, but a pasted name still clones.
          if (!current) return;
          setListed({ gh: true, signed_in: true, repos: [] });
          setProblem(reason(error));
        },
      );
    return () => {
      current = false;
    };
  }, [open]);

  const query = text.trim().toLowerCase();
  const repos = (listed?.repos ?? []).filter((repo) => repo.nameWithOwner.toLowerCase().includes(query));
  const clone = async () => {
    if (query === "" || busy || listed === null) return;
    setBusy(true);
    setProblem(null);
    try {
      onCloned(await daemon().cloneRepo(text.trim()));
      onClose();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Clone from GitHub")}</DialogTitle>
          <DialogDescription>{t("Pick one of your repositories, or paste its link or owner/name. Plural clones it into the Plural folder in your home and opens it.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <Input
            autoFocus
            value={text}
            disabled={busy}
            spellCheck={false}
            placeholder={t("Search, or paste owner/name or a link")}
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && void clone()}
          />
          {listed === undefined ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="xs" /> {t("Looking for your repositories…")}
            </p>
          ) : listed === null ? (
            <p className="text-xs text-destructive-foreground">{t("Plural on this computer is too old to clone a repository. Update it first.")}</p>
          ) : !listed.signed_in ? (
            <p className="text-xs text-muted-foreground">{listed.gh ? t("To list your repositories, sign in to GitHub on this computer: run gh auth login.") : t("To list your repositories, install the GitHub CLI (gh) on this computer and run gh auth login.")}</p>
          ) : repos.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("None of your repositories match. Clone takes what you typed.")}</p>
          ) : (
            <ul className="-mx-1 max-h-64 overflow-y-auto">
              {repos.map((repo) => (
                <li key={repo.nameWithOwner}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setText(repo.nameWithOwner)}
                    className={cn("flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent", repo.nameWithOwner.toLowerCase() === query && "bg-accent")}
                  >
                    <GitBranchIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 truncate text-sm">
                        {repo.nameWithOwner}
                        {repo.isPrivate ? <LockIcon className="size-3 shrink-0 text-muted-foreground" aria-label={t("Private repository")} /> : null}
                      </span>
                      {repo.description ? <span className="block truncate text-2xs text-muted-foreground">{repo.description}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {problem !== null ? <p className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button disabled={query === "" || busy || listed === null} onClick={() => void clone()}>
            {busy ? (
              <>
                <Spinner /> {t("Cloning…")}
              </>
            ) : (
              t("Clone")
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
