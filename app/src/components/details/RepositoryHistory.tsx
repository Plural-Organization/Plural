// The other two lists of the Changes tab: the commits, of the branch or of one file, and what was put aside.
// Either opens in the wide diff, like the changes on disk.
import { ArchiveIcon, ArchiveRestoreIcon, CopyPlusIcon, HistoryIcon, Trash2Icon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { agoPhrase, reason, shell, type Commit, type GitStatus, type Stash } from "~/platform";
import type { Changes } from "~/session/useChanges";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Notice } from "./ChangesTab";

type Open = (file: string | null, commit: string | null) => void;

function Empty({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center text-muted-foreground [&>svg]:mb-1 [&>svg]:size-5">
      {icon}
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="max-w-64 text-xs text-pretty">{text}</p>
    </div>
  );
}

const ROW = "min-w-0 flex-1 rounded-md px-1.5 py-1.5 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function CommitList({ changes, repo, status, onOpen }: { changes: Changes; repo: string; status: GitStatus & { repo: true }; onOpen: Open }) {
  const { room, view, setView } = changes;
  const { path } = view;
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const load = useCallback(
    async (skip: number) => {
      const mine = ++latest.current;
      setLoading(true);
      try {
        const page = await shell().gitLog(room, repo, path, skip);
        if (mine !== latest.current) return;
        setCommits((current) => (skip === 0 ? page.commits : [...(current ?? []), ...page.commits]));
        setMore(page.more);
        setError(null);
      } catch (caught) {
        if (mine === latest.current) setError(reason(caught));
      } finally {
        if (mine === latest.current) setLoading(false);
      }
    },
    [room, repo, path],
  );
  // From the start when the branch has another last commit: the pages would no longer fit together.
  const tip = status.last?.sha;
  useEffect(() => {
    setCommits(null);
    void load(0);
    return () => void latest.current++;
  }, [load, tip]);

  return (
    <div className="flex flex-col pb-3">
      {path === null ? null : (
        <div className="mb-1 flex items-center gap-1.5 ps-1.5 text-xs text-muted-foreground">
          <span className="shrink-0">{t("History of")}</span>
          <span className="min-w-0 truncate font-mono text-foreground" title={path}>{path}</span>
          <Button size="icon-xs" variant="ghost-muted" className="ms-auto" title={t("Show every commit")} aria-label={t("Show every commit")} onClick={() => setView({ tab: "history", path: null })}>
            <XIcon />
          </Button>
        </div>
      )}
      {error === null ? null : <Notice text={error} />}
      {commits === null ? (
        error === null ? <div className="flex justify-center py-8 text-muted-foreground"><Spinner /></div> : null
      ) : commits.length === 0 ? (
        <Empty icon={<HistoryIcon />} title={t("No commits yet")} text={path === null ? t("Commits of this branch show up here.") : t("No commit has this file yet.")} />
      ) : (
        commits.map((commit, index) => (
          <div key={commit.sha} className="flex items-center rounded-lg transition-colors duration-150 hover:bg-accent/60">
            <button type="button" className={ROW} title={commit.subject} onClick={() => onOpen(commit.path, commit.sha)}>
              <span className="block truncate text-xs text-foreground">{commit.subject || t("No message")}</span>
              <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                {/* Without a branch to follow, which of them were pushed is not known. */}
                {path === null && status.upstream !== null && index < status.ahead ? <span className="size-1.5 shrink-0 rounded-full bg-warning" title={t("Not pushed yet")} /> : null}
                <span className="min-w-0 truncate">{commit.author}</span>
                <span className="shrink-0">{agoPhrase(commit.at)}</span>
                <span className="ms-auto shrink-0 font-mono">{commit.sha.slice(0, 7)}</span>
              </span>
            </button>
          </div>
        ))
      )}
      {more && commits !== null ? (
        <Button size="xs" variant="ghost-muted" className="mt-1 self-center" disabled={loading} onClick={() => void load(commits.length)}>
          {loading ? <Spinner /> : null} {t("Show more")}
        </Button>
      ) : null}
    </div>
  );
}

/** `moveFiles` asks first while the agent works: a stash changes files under its hands. */
export function StashList({ changes, repo, status, moveFiles, onOpen }: { changes: Changes; repo: string; status: GitStatus; moveFiles: (key: string, work: () => Promise<unknown>) => void; onOpen: Open }) {
  const { room, busy, act } = changes;
  const [stashes, setStashes] = useState<Stash[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drop, setDrop] = useState<Stash | null>(null);
  useEffect(() => {
    let stale = false;
    shell()
      .gitStashes(room, repo)
      .then(
        (next) => {
          if (stale) return;
          setStashes(next);
          setError(null);
        },
        (caught) => void (stale || setError(reason(caught))),
      );
    return () => {
      stale = true;
    };
    // `status` is a new object each time git was read again.
  }, [room, repo, status]);

  return (
    <div className="flex flex-col pb-3">
      {error === null ? null : <Notice text={error} />}
      {stashes === null ? (
        error === null ? <div className="flex justify-center py-8 text-muted-foreground"><Spinner /></div> : null
      ) : stashes.length === 0 ? (
        <Empty icon={<ArchiveIcon />} title={t("Nothing put aside")} text={t("Stash puts every change aside, so that you can come back to it later.")} />
      ) : (
        stashes.map((stash) => {
          // "On main: name", or "WIP on main: 1a2b3c4 the last commit" for one without a name.
          const [, place = "", name = stash.subject] = stash.subject.match(/^((?:WIP on|On) [^:]+): ([^]*)$/) ?? [];
          return (
            <div key={stash.sha} className="group flex items-center rounded-lg pe-1 transition-colors duration-150 hover:bg-accent/60">
              <button type="button" className={ROW} title={stash.subject} onClick={() => onOpen(null, stash.sha)}>
                <span className="block truncate text-xs text-foreground">{name}</span>
                <span className="flex gap-1.5 text-2xs text-muted-foreground">
                  <span className="min-w-0 truncate">{place.replace(/^(WIP on|On) /, "")}</span>
                  <span className="shrink-0">{agoPhrase(stash.at)}</span>
                </span>
              </button>
              {busy === stash.sha ? <Spinner className="me-1 size-3" /> : null}
              <Button size="icon-xs" variant="ghost-muted" disabled={busy !== null} title={t("Bring back and take off the list")} aria-label={t("Bring back {name}", { name })} onClick={() => moveFiles(stash.sha, () => shell().gitApplyStash(room, repo, stash.sha, true))}>
                <ArchiveRestoreIcon />
              </Button>
              <Button size="icon-xs" variant="ghost-muted" disabled={busy !== null} title={t("Bring back and keep on the list")} aria-label={t("Bring back {name} and keep it on the list", { name })} onClick={() => moveFiles(stash.sha, () => shell().gitApplyStash(room, repo, stash.sha, false))}>
                <CopyPlusIcon />
              </Button>
              <Button size="icon-xs" variant="ghost-destructive" disabled={busy !== null} title={t("Delete")} aria-label={t("Delete {name}", { name })} onClick={() => setDrop(stash)}>
                <Trash2Icon />
              </Button>
            </div>
          );
        })
      )}
      <Dialog open={drop !== null} onOpenChange={(open) => !open && setDrop(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Delete this stash?")}</DialogTitle>
            <DialogDescription>{t("The changes put aside in it are gone for good: {name}", { name: drop?.subject ?? "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDrop(null)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="destructive"
              autoFocus
              onClick={() => {
                if (drop === null) return;
                setDrop(null);
                void act(drop.sha, () => shell().gitDropStash(room, repo, drop.sha));
              }}
            >
              {t("Delete")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
