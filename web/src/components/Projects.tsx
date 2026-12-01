import { Button, Label, ListBox, Spinner, type Selection } from "@heroui/react";
import { Folder, FolderPlus, Plus } from "@phosphor-icons/react";
import type { ProjectGroup, Thread } from "../lib/projects";

// What is being started or opened, so its row can say so.
export type ProjectsBusy = { kind: "folder" } | { kind: "project"; id: string } | { kind: "thread"; room: string } | null;

interface ProjectsProps {
  projects: ProjectGroup[];
  active: string | null;
  busy: ProjectsBusy;
  onOpenFolder: () => void;
  onNewSession: (project: string) => void;
  onOpenThread: (thread: Thread) => void;
}

// This computer's folders and their sessions, as in the desktop app: a session opens as a chat, and a folder
// starts a new one in it.
export function Projects({ projects, active, busy, onOpenFolder, onNewSession, onOpenThread }: ProjectsProps) {
  const selected = new Set(active === null ? [] : [active]);
  const pick = (keys: Selection) => {
    if (keys === "all") return;
    const room = String([...keys][0] ?? "");
    const thread = projects.flatMap((project) => project.threads).find((item) => item.room === room);
    if (thread !== undefined && room !== active) onOpenThread(thread);
  };

  return (
    <section aria-label="Projects" className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-2.5 pt-1">
        <span className="text-xs font-medium text-muted">Projects</span>
        <Button isIconOnly variant="ghost" size="sm" aria-label="Open a project folder" onPress={onOpenFolder} isDisabled={busy?.kind === "folder"}>
          {busy?.kind === "folder" ? <Spinner size="sm" color="current" /> : <FolderPlus size={16} />}
        </Button>
      </div>
      {projects.length === 0 ? (
        <button type="button" className="project-empty" onClick={onOpenFolder}>
          <FolderPlus size={17} />
          <span>Open a project folder to start a session there.</span>
        </button>
      ) : (
        projects.map((project) => (
          <div key={project.id} className="project">
            <div className="project-head">
              <Folder size={15} className="flex-none text-muted" />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{project.name}</span>
              <Button isIconOnly variant="ghost" size="sm" className="project-new" aria-label={`New session in ${project.name}`} onPress={() => onNewSession(project.id)} isDisabled={busy !== null}>
                {busy?.kind === "project" && busy.id === project.id ? <Spinner size="sm" color="current" /> : <Plus size={14} />}
              </Button>
            </div>
            <ListBox aria-label={`Sessions in ${project.name}`} selectionMode="single" selectedKeys={selected} onSelectionChange={pick}>
              {project.threads.map((thread) => (
                <ListBox.Item key={thread.room} id={thread.room} textValue={thread.title}>
                  <Label className="min-w-0 flex-1 truncate">{thread.title}</Label>
                  {busy?.kind === "thread" && busy.room === thread.room ? (
                    <Spinner size="sm" color="current" />
                  ) : thread.hostLink !== null ? (
                    <i className="status-dot" data-status="live" title="Running on this computer" />
                  ) : null}
                </ListBox.Item>
              ))}
            </ListBox>
          </div>
        ))
      )}
    </section>
  );
}
