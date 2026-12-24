// Tasks an agent adds for the person it works for (ADR 0057): the whole of each before it is sent, and a way to it after.
import { FileIcon, ListTodoIcon } from "lucide-react";
import { createContext, use } from "react";
import { t } from "~/i18n";
import type { AddedTask, AskedFiles, AskedHandover, AskedTasks } from "~/lib/taskCalls";
import { Words } from "./parts";

/** Opens a task in its channel; null where there is no channel to show. */
export const OpenTask = createContext<((task: string) => void) | null>(null);

/** Every word of what is asked: this is what goes out in the person's name. */
export function AskedTaskList({ asked }: { asked: AskedTasks }) {
  return (
    <ol tabIndex={0} aria-label={t("The tasks in full")} className="max-h-72 divide-y divide-foreground/[0.08] overflow-y-auto rounded-lg border border-foreground/[0.08] bg-background/60 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {asked.tasks.map((task, index) => {
        const facts = [
          task.now ? t("Up next") : null,
          task.repository,
          task.offerTo !== null ? t("Offered to {name}", { name: task.offerTo }) : null,
          task.files.length > 0 ? t("With files: {names}", { names: task.files.join(", ") }) : null,
          task.after.length > 0 ? t("After {tasks}", { tasks: task.after.join(", ") }) : null,
        ].filter((fact) => fact !== null);
        return (
          <li key={index} className="flex flex-col gap-1 px-3 py-2.5">
            <p className="text-sm font-medium wrap-anywhere"><Words text={task.title} /></p>
            <p className="text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85"><Words text={task.text} /></p>
            {facts.length > 0 ? <p className="text-xs wrap-anywhere text-muted-foreground"><Words text={facts.join(" · ")} /></p> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** The path of each file that goes out, whole: its name alone would not say which one it is. */
export function AskedFileList({ asked }: { asked: Pick<AskedFiles, "files"> }) {
  return (
    <ul tabIndex={0} aria-label={t("Files")} className="max-h-48 divide-y divide-foreground/[0.08] overflow-y-auto rounded-lg border border-foreground/[0.08] bg-background/60 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {asked.files.map((path, index) => (
        <li key={index} className="flex items-start gap-2 px-3 py-2 text-sm">
          <FileIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 wrap-anywhere"><Words text={path} /></span>
        </li>
      ))}
    </ul>
  );
}

/** The whole note, and the files that go with the work: the channel reads the one and the branch gets the others. */
export function AskedHandoverCard({ asked }: { asked: AskedHandover }) {
  return (
    <div className="flex flex-col gap-2">
      <p tabIndex={0} aria-label={t("Note with the work")} className="max-h-72 overflow-y-auto rounded-lg border border-foreground/[0.08] bg-background/60 px-3 py-2.5 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"><Words text={asked.note} /></p>
      {asked.files.length > 0 ? (
        <>
          <p className="text-xs text-muted-foreground">{t("Not committed yet, will be committed and go with it")}</p>
          <AskedFileList asked={asked} />
        </>
      ) : null}
    </div>
  );
}

export function AddedTaskList({ tasks }: { tasks: AddedTask[] }) {
  const open = use(OpenTask);
  return (
    <ul className="flex max-w-xl flex-col divide-y overflow-hidden rounded-xl border">
      {tasks.map((task) => {
        const inside = (
          <>
            <ListTodoIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium" title={task.title}>{task.title}</span>
              <span className="block truncate text-xs text-muted-foreground">{t("Task t{number} in #{channel}", { number: String(task.number), channel: task.channel })}</span>
            </span>
          </>
        );
        return (
          <li key={task.id}>
            {open === null ? (
              <div className="flex items-center gap-2.5 px-3 py-2 text-sm">{inside}</div>
            ) : (
              <button type="button" onClick={() => open(task.id)} className="flex w-full items-center gap-2.5 px-3 py-2 text-start text-sm outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                {inside}
                <span className="shrink-0 text-xs font-medium">{t("Open")}</span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
