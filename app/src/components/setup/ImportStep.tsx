// First run, for someone who already works with Claude Code or Codex: the folders those agents
// worked in, to open as projects in one go. Their sessions then sit under each project, and
// opening one continues it here with its history. Nothing is copied or changed until then.
import { CheckIcon } from "lucide-react";
import { t } from "~/i18n";
import { foreignAgent, whereabouts, type ForeignProject } from "~/lib/foreign-agents";
import { cn } from "~/lib/utils";
import { agoPhrase, folderName } from "~/platform";
import { ProviderLogo } from "../ProviderLogo";

export function ImportStep({ projects, picked, onPick }: { projects: ForeignProject[]; picked: ReadonlySet<string>; onPick: (folder: string, on: boolean) => void }) {
  return (
    <ul className="flex max-h-[min(17rem,34dvh)] flex-col gap-1 overflow-y-auto pe-1" aria-label={t("Projects from other agents")}>
      {projects.map((project) => {
        const on = picked.has(project.folder);
        return (
          <li key={project.folder}>
            <label className={cn("flex min-w-0 cursor-pointer items-center gap-3 rounded-xl p-2.5 ring-1 ring-inset transition-colors", on ? "bg-foreground/[0.05] ring-foreground/12" : "ring-foreground/6 hover:bg-foreground/[0.03]")}>
              <input type="checkbox" className="peer sr-only" checked={on} onChange={(event) => onPick(project.folder, event.target.checked)} />
              <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded-[5px] ring-1 ring-inset peer-focus-visible:ring-2 peer-focus-visible:ring-primary", on ? "bg-primary text-primary-foreground ring-primary" : "ring-foreground/25")}>
                {on ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{folderName(project.folder)}</span>
                <span className="block truncate text-2xs text-muted-foreground" title={project.folder}>
                  {project.sessions === 1 ? t("1 session") : t("{count} sessions", { count: project.sessions })} · {agoPhrase(project.updatedAt)} · {whereabouts(project.folder)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {project.sources.map((source) => (
                  <ProviderLogo key={source} id={foreignAgent(source).logo} label={foreignAgent(source).name} size={16} />
                ))}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
