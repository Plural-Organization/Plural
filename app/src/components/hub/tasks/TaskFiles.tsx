// The files of a task (ADR 0057): what people attached and what agents made, opened here without leaving it.
// They come from other people and their agents, so a page among them runs in a frame with no way into the app.
import type { TeamTask, TeamTaskFile } from "@plural/client";
import { BotIcon, DownloadIcon, FileCodeIcon, FileIcon, FileTextIcon, ImageIcon, MicIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { frameDocument, MAX_TASK_FILES, viewOf, type FileView } from "~/lib/taskFiles";
import { SITE_SANDBOX } from "~/lib/siteSandbox";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { attachmentBytes, prepare, saveAttachment, sizeOf, useAttachment, type Pending } from "~/state/attachments";
import { hub } from "~/state/hub";
import { Markdown } from "../../chat/Markdown";
import { ConfirmDelete } from "../../ConfirmDelete";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Spinner } from "../../ui/spinner";
import type { ChatPeople } from "../ChannelChat";
import { personName, taskProblem, Words } from "./parts";

const ICONS: Record<FileView, typeof FileIcon> = { image: ImageIcon, page: FileCodeIcon, markdown: FileTextIcon, text: FileTextIcon, audio: MicIcon, none: FileIcon };

function Thumbnail({ id }: { id: string }) {
  const { url } = useAttachment(id);
  return url === null ? <ImageIcon className="size-4 text-muted-foreground" /> : <img src={url} alt="" className="size-full object-cover" />;
}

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

const SHOWN_CHARS = 200_000;

/** A page somebody's agent made. Its scripts run, apart from the app and with the network closed to them. */
function Page({ name, html }: { name: string; html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      if ((event.data as { from?: unknown } | null)?.from === "plural-frame-ready") frame.current.contentWindow?.postMessage({ from: "plural-frame-page", html: frameDocument(html) }, "*");
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [html]);
  return <iframe ref={frame} title={name} sandbox={SITE_SANDBOX} src="./assets/canvas-frame.html" className="size-full border-0 bg-white" />;
}

function FileViewer({ held, onClose }: { held: TeamTaskFile; onClose: () => void }) {
  const { file } = held;
  const view = viewOf(file.name, file.mime);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const picture = file.kind === "image";
  useEffect(() => {
    if (picture || view === "audio") return;
    let alive = true;
    void attachmentBytes(file.id).then(
      (bytes) => alive && setText(new TextDecoder().decode(bytes)),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [file.id, picture, view]);
  return (
    <Dialog open onOpenChange={(shown) => !shown && onClose()}>
      <DialogPopup className="h-[85vh] max-w-5xl">
        <div className="flex items-center gap-2 border-b py-2.5 ps-4 pe-12">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm"><Words text={file.name} /></DialogTitle>
          <Button size="sm" variant="ghost" onClick={() => void saveAttachment(file.id, file.name).catch(() => setFailed(true))}>
            <DownloadIcon /> {t("Download")}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {failed ? <p role="alert" className="p-6 text-sm text-muted-foreground">{t("Could not load")}</p>
          : picture ? <Picture id={file.id} name={file.name} />
          : view === "audio" ? <Sound id={file.id} />
          : text === null ? <Spinner className="m-6" />
          : view === "page" ? <Page name={file.name} html={text} />
          : view === "markdown" ? <Markdown text={text.slice(0, SHOWN_CHARS)} className="mx-auto max-w-3xl px-6 py-5" />
          : <pre className="p-4 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">{text.slice(0, SHOWN_CHARS)}</pre>}
          {text !== null && view !== "page" && text.length > SHOWN_CHARS ? <p className="px-6 pb-5 text-xs text-muted-foreground">{t("Only the start is shown. Download the file for the rest.")}</p> : null}
        </div>
        {view === "page" ? <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t("This page runs apart from Plural and cannot reach your data.")}</p> : null}
      </DialogPopup>
    </Dialog>
  );
}

function Picture({ id, name }: { id: string; name: string }) {
  const { url, error } = useAttachment(id);
  if (error) return <p role="alert" className="p-6 text-sm text-muted-foreground">{t("Could not load")}</p>;
  return url === null ? <Spinner className="m-6" /> : <img src={url} alt={name} className="mx-auto h-full object-contain" />;
}

function Sound({ id }: { id: string }) {
  const { url } = useAttachment(id);
  return url === null ? <Spinner className="m-6" /> : <audio controls src={url} className="m-6" />;
}
