import { Alert, Button, Spinner } from "@heroui/react";
import { ArrowLeft, Folder, FolderPlus, Plus, SlidersHorizontal } from "@phosphor-icons/react";
import type { JoinLink } from "@plural/client";
import { useProjects } from "../hooks/useProjects";
import { useStarter } from "../hooks/useStarter";
import type { Account } from "../lib/accounts";
import { sinceText } from "../lib/sinceText";

// How many sessions to offer: a start page, not a history.
const RECENT = 4;

interface StartStepProps {
  account: Account;
  onBack: () => void;
  /** The form with every option: a name, the team, the relay. */
  onOptions: () => void;
  onOpen: (link: JoinLink, name: string) => void;
}

// The last step of the setup, as the desktop app starts: one press opens a session in a folder, as a chat. The
// folders this computer already works in come first, and the sessions it keeps can be picked up again.
export function StartStep({ account, onBack, onOptions, onOpen }: StartStepProps) {
  const { projects, refresh } = useProjects(true);
  const host = account.name !== "" ? account.name : (account.email.split("@")[0] ?? "host");
  const starter = useStarter(host, account.email, onOpen, refresh);
  const { busy } = starter;
  const recent = projects
    .flatMap((project) => project.threads.map((thread) => ({ ...thread, project: project.name })))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, RECENT);

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 font-display text-3xl font-medium tracking-[-0.022em]">{recent.length === 0 ? "Start your first session" : "Start a session"}</h1>
        <p className="m-0 text-[15px] leading-relaxed text-muted text-pretty">Pick a project folder. The session opens as a chat, and the agent works only inside that folder.</p>
      </div>

      {projects.length === 0 ? (
        <button type="button" className="start-tile" onClick={starter.openFolder} disabled={busy !== null}>
          <span className="start-tile__icon">{busy !== null ? <Spinner size="sm" color="current" /> : <FolderPlus size={22} />}</span>
          <span className="flex min-w-0 flex-col items-start gap-0.5">
            <span className="text-[16px] font-medium">Open a project folder</span>
            <span className="text-[13px] text-muted">Your computer asks which folder; the session starts there.</span>
          </span>
        </button>
      ) : (
        <section aria-labelledby="start-new" className="flex flex-col gap-2.5">
          <h2 id="start-new" className="m-0 text-[13px] font-medium text-muted">New session in</h2>
          <div className="flex flex-wrap gap-2">
            {projects.map((project) => (
              <Button key={project.id} variant="secondary" onPress={() => starter.startIn(project.id)} isDisabled={busy !== null}>
                {busy?.kind === "project" && busy.id === project.id ? <Spinner size="sm" color="current" /> : <Plus size={15} />}
                {project.name}
              </Button>
            ))}
            <Button variant="ghost" onPress={starter.openFolder} isDisabled={busy !== null}>
              {busy?.kind === "folder" ? <Spinner size="sm" color="current" /> : <FolderPlus size={16} />}
              Another folder…
            </Button>
          </div>
        </section>
      )}

      {recent.length === 0 ? null : (
        <section aria-labelledby="start-recent" className="flex flex-col gap-1.5">
          <h2 id="start-recent" className="m-0 text-[13px] font-medium text-muted">Pick up where you left off</h2>
          <ul className="start-recent m-0 list-none p-0">
            {recent.map((thread) => (
              <li key={thread.room}>
                <button type="button" onClick={() => starter.openThread(thread)} disabled={busy !== null}>
                  <Folder size={15} className="flex-none text-muted" />
                  <span className="min-w-0 flex-1 truncate text-left">{thread.title}</span>
                  <span className="flex-none text-[13px] text-muted">
                    <span className="max-sm:hidden">{thread.project} · </span>
                    {sinceText(thread.updatedAt)}
                  </span>
                  {busy?.kind === "thread" && busy.room === thread.room ? (
                    <Spinner size="sm" color="current" />
                  ) : thread.hostLink !== null ? (
                    <i className="status-dot" data-status="live" title="Running on this computer" />
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {starter.problem === null ? null : (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{starter.problem}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" onPress={onBack}>
          <ArrowLeft size={15} />
          Back
        </Button>
        <Button variant="ghost" onPress={onOptions}>
          <SlidersHorizontal size={15} />
          More options
        </Button>
      </div>
    </>
  );
}
