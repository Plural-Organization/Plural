// The files of a task (ADR 0057): what people attached and what agents made, opened here without leaving it.
// They come from other people and their agents, so a page among them runs in a frame with no way into the app.
import type { TeamTask, TeamTaskFile } from "@plural/client";
import { BotIcon, DownloadIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { MAX_TASK_FILES, viewOf } from "~/lib/taskFiles";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { prepare, saveAttachment, sizeOf, useAttachment, type Pending } from "~/state/attachments";
import { hub } from "~/state/hub";
import { ConfirmDelete } from "../../ConfirmDelete";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Spinner } from "../../ui/spinner";
import type { ChatPeople } from "../ChannelChat";
import { FileBody, ICONS, Thumbnail } from "../files/FileBody";
import { personName, taskProblem, Words } from "./parts";

/** One file in a list: what it is, its name with nothing in it hidden, and what can be done with it. */
function FileRow({ icon, name, note, onOpen, children }: { icon: ReactNode; name: string; note: ReactNode; onOpen?: (() => void) | undefined; children?: ReactNode }) {
  const words = (
    <>
      <span className="block truncate text-sm font-medium" title={name}><Words text={name} /></span>
      <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground [&>svg]:size-3 [&>svg]:shrink-0">{note}</span>
    </>
  );
  return (
    <li className="relative flex items-center gap-2.5 border-t px-2.5 py-2 first:border-t-0 has-[button:hover]:bg-muted/40">
      <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground [&>svg]:size-4">{icon}</span>
      {onOpen === undefined ? (
        <span className="min-w-0 flex-1">{words}</span>
      ) : (
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-start outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">
          {words}
        </button>
      )}
      <span className="relative z-1 flex shrink-0 items-center">{children}</span>
    </li>
  );
}

const LIST = "overflow-hidden rounded-lg border";

/** The button that picks files, and takes what is pasted or dropped where `useDrop` puts it. */
function PickFiles({ busy, disabled, onFiles }: { busy: boolean; disabled: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          onFiles([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={busy || disabled} onClick={() => input.current?.click()}>
        {busy ? <Spinner size="sm" /> : <PaperclipIcon />} {t("Attach files")}
      </Button>
    </>
  );
}

/** What takes files dropped on it or pasted into it. */
export function takesFiles(onFiles: (files: File[]) => void) {
  const from = (data: DataTransfer) => [...data.files];
  return {
    onDragOver: (event: React.DragEvent) => event.dataTransfer.types.includes("Files") && event.preventDefault(),
    onDrop: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      onFiles(from(event.dataTransfer));
    },
    onPaste: (event: React.ClipboardEvent) => {
      const files = from(event.clipboardData);
      // Text copied from some apps brings a picture of itself along: the text is what was meant.
      if (files.length === 0 || event.clipboardData.types.includes("text/plain")) return;
      event.preventDefault();
      onFiles(files);
    },
  };
}

/** Makes the picked files ready, as many as there is room for; what cannot go is said. */
export async function readyFiles(files: readonly File[], room: number): Promise<{ ready: Pending[]; problem: string | null }> {
  const ready: Pending[] = [];
  let problem = files.length > room ? t("A task holds at most {count} files.", { count: MAX_TASK_FILES }) : null;
  for (const file of files.slice(0, Math.max(0, room))) {
    try {
      ready.push(await prepare(file));
    } catch (error) {
      problem = reason(error);
    }
  }
  return { ready, problem };
}

/** The files a new task will have, still on this computer. */
export function PendingFiles({ items, busy, onFiles, onRemove }: { items: readonly Pending[]; busy: boolean; onFiles: (files: File[]) => void; onRemove: (key: string) => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      {items.length > 0 ? (
        <ul aria-label={t("Files")} className={cn(LIST, "w-full")}>
          {items.map(({ key, file, preview, size }) => {
            const Icon = ICONS[viewOf(file.name, file.mime)];
            return (
              <FileRow key={key} icon={file.kind === "image" && preview !== null ? <img src={preview} alt="" className="size-full object-cover" /> : <Icon />} name={file.name} note={sizeOf(size)}>
                <Button type="button" size="icon-sm" variant="ghost" disabled={busy} aria-label={t("Remove {name}", { name: file.name })} title={t("Remove")} onClick={() => onRemove(key)}>
                  <XIcon />
                </Button>
              </FileRow>
            );
          })}
        </ul>
      ) : null}
      <div className="flex items-center gap-2.5">
        <PickFiles busy={busy} disabled={items.length >= MAX_TASK_FILES} onFiles={onFiles} />
        <span className="text-xs text-muted-foreground">{t("Up to {count} files, 5 MB each", { count: MAX_TASK_FILES })}</span>
      </div>
    </div>
  );
}

function madeNote(held: TeamTaskFile, people: ChatPeople): ReactNode {
  const name = personName(people, held.added_by);
  return (
    <>
      {held.made_by === "agent" ? <BotIcon aria-hidden /> : null}
      <span className="truncate">
        {held.made_by === "agent" ? t("Made by {name}'s agent", { name }) : name} · {sizeOf(held.file.size)}
      </span>
    </>
  );
}

/** The files of a task that is there: each is added and taken off at once. */
export function TaskFiles({ task, people, editable, onChange }: { task: TeamTask; people: ChatPeople; editable: boolean; onChange: (task: TeamTask) => void }) {
  const files = task.files ?? [];
  const [open, setOpen] = useState<TeamTaskFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<TeamTaskFile | null>(null);
  const add = async (picked: File[]) => {
    if (busy || picked.length === 0) return;
    setBusy(true);
    const { ready, problem: refused } = await readyFiles(picked, MAX_TASK_FILES - files.length);
    let said = refused;
    try {
      for (const item of ready) {
        const stored = await hub().upload(task.channel_id, item.file);
        onChange(await hub().addTaskFile(task.id, { id: stored.id }));
      }
    } catch (error) {
      said = taskProblem(error);
    }
    setProblem(said);
    setBusy(false);
  };
  const act = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(taskProblem(error));
    }
  };
  const mayRemove = (held: TeamTaskFile) => editable && (held.added_by === people.me || task.created_by === people.me || people.manages);
  if (files.length === 0 && !editable) return null;
  return (
    <section aria-label={t("Files")} className="mt-5 flex flex-col items-start gap-2" {...(editable ? takesFiles((picked) => void add(picked)) : {})}>
      {files.length > 0 ? (
        <ul className={cn(LIST, "w-full")}>
          {files.map((held) => {
            const { file } = held;
            const view = viewOf(file.name, file.mime);
            const Icon = ICONS[view];
            return (
              <FileRow key={file.id} icon={file.kind === "image" ? <Thumbnail id={file.id} /> : <Icon />} name={file.name} note={madeNote(held, people)} onOpen={view === "none" ? undefined : () => setOpen(held)}>
                <Button size="icon-sm" variant="ghost" title={t("Download")} aria-label={t("Download {name}", { name: file.name })} onClick={() => void act(() => saveAttachment(file.id, file.name))}>
                  <DownloadIcon />
                </Button>
                {mayRemove(held) ? (
                  <Button size="icon-sm" variant="ghost" title={t("Remove")} aria-label={t("Remove {name}", { name: file.name })} onClick={() => setRemoving(held)}>
                    <XIcon />
                  </Button>
                ) : null}
              </FileRow>
            );
          })}
        </ul>
      ) : null}
      {editable ? <PickFiles busy={busy} disabled={files.length >= MAX_TASK_FILES} onFiles={(picked) => void add(picked)} /> : null}
      {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
      {open !== null ? <FileViewer held={open} onClose={() => setOpen(null)} /> : null}
      <ConfirmDelete
        open={removing !== null}
        title={t("Remove {name}?", { name: removing?.file.name ?? "" })}
        description={t("It goes from the task for everyone. This cannot be undone.")}
        action={t("Remove")}
        onConfirm={async () => {
          if (removing !== null) onChange(await hub().removeTaskFile(task.id, removing.file.id));
        }}
        onClose={() => setRemoving(null)}
      />
    </section>
  );
}

function FileViewer({ held, onClose }: { held: TeamTaskFile; onClose: () => void }) {
  const { file } = held;
  const [failed, setFailed] = useState(false);
  return (
    <Dialog open onOpenChange={(shown) => !shown && onClose()}>
      <DialogPopup className="h-[85vh] max-w-5xl">
        <div className="flex items-center gap-2 border-b py-2.5 ps-4 pe-12">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm"><Words text={file.name} /></DialogTitle>
          <Button size="sm" variant="ghost" onClick={() => void saveAttachment(file.id, file.name).catch(() => setFailed(true))}>
            <DownloadIcon /> {t("Download")}
          </Button>
        </div>
        {failed ? <p role="alert" className="border-b px-4 py-2 text-xs text-destructive-foreground">{t("Could not load")}</p> : null}
        <FileBody file={file} />
      </DialogPopup>
    </Dialog>
  );
}
