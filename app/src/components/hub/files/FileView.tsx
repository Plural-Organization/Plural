// One file of a channel (ADR 0062): what is in it, what the team says about it, and its versions. A note stays on the
// words or the place it is about, and "Fix with an agent" gives them all to this person's agent.
import type { ChannelFile, ChannelFileDetail, ContextEntry, FileNote, HubChannel } from "@plural/client";
import { ArrowLeftIcon, BookPlusIcon, BotIcon, CheckIcon, DownloadIcon, EllipsisIcon, RotateCcwIcon, SendIcon, SparklesIcon, Trash2Icon, UploadIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { fileLink, quoteRange } from "~/lib/files";
import { viewOf } from "~/lib/taskFiles";
import { cn } from "~/lib/utils";
import { folderName } from "~/platform";
import { prepare, saveAttachment } from "~/state/attachments";
import { useFile } from "~/state/files";
import { hub } from "~/state/hub";
import { ConfirmDelete } from "../../ConfirmDelete";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { ListSkeleton } from "../../ui/skeleton";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { ago } from "../ChannelBlock";
import type { ChatPeople } from "../ChannelChat";
import { once, personName, Pick, Words } from "../tasks/parts";
import { FileBody } from "./FileBody";
import type { FilesHost } from "./FilesTab";
import { fileProblem } from "./parts";

export interface FixHost {
  folders: string[];
  pickFolder: () => Promise<string | null>;
  /** Starts the session and gives the agent the file; false when the person changed their mind. */
  start: (file: ChannelFile, channel: string, folder: string, words: string) => Promise<boolean>;
}

type Place = { quote: string } | { point: { x: number; y: number } } | null;

/** Marks the words notes are about, where the browser can: nothing is changed in the text itself. */
function useMarks(root: HTMLElement | null, notes: readonly FileNote[], chosen: string | null) {
  useEffect(() => {
    const marks = typeof CSS === "undefined" ? undefined : CSS.highlights;
    if (marks === undefined || root === null) return;
    const mark = () => {
      const ranges = notes.flatMap((note) => {
        const range = note.quote ? quoteRange(root, note.quote) : null;
        return range === null ? [] : [{ id: note.id, range }];
      });
      marks.set("file-note", new Highlight(...ranges.map((item) => item.range)));
      const picked = ranges.find((item) => item.id === chosen);
      marks.set("file-note-chosen", new Highlight(...(picked ? [picked.range] : [])));
      return picked?.range.startContainer.parentElement;
    };
    mark()?.scrollIntoView({ block: "center", behavior: "smooth" });
    // Code in a text is coloured a moment after it came, in new elements.
    const watch = new MutationObserver(() => void mark());
    watch.observe(root, { childList: true, subtree: true });
    return () => {
      watch.disconnect();
      marks.delete("file-note");
      marks.delete("file-note-chosen");
    };
  }, [root, notes, chosen]);
}

function Note({ note, people, writable, chosen, onChoose, onDone, onDelete }: { note: FileNote; people: ChatPeople; writable: boolean; chosen: boolean; onChoose: () => void; onDone: (resolved: boolean) => void; onDelete: () => void }) {
  const done = note.resolved_at != null;
  const placed = !done && (note.quote != null || note.point != null);
  return (
    <li className={cn("group/note flex flex-col gap-1 rounded-lg border px-3 py-2.5 text-sm", chosen && "border-warning/60 bg-warning-surface", done && "opacity-70")}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 truncate font-medium text-foreground">{personName(people, note.author)}</span>
        <span className="shrink-0">{ago(note.created_at)}</span>
        <span className="flex-1" />
        {writable && (note.author === people.me || people.manages) ? (
          <Button size="icon-xs" variant="ghost" title={t("Delete note")} aria-label={t("Delete note")} onClick={onDelete}><Trash2Icon /></Button>
        ) : null}
        {writable ? (
          <Button size="icon-xs" variant="ghost" title={done ? t("Open again") : t("Mark as done")} aria-label={done ? t("Open again") : t("Mark as done")} onClick={() => onDone(!done)}>{done ? <RotateCcwIcon /> : <CheckIcon />}</Button>
        ) : null}
      </div>
      {note.quote != null || note.point != null ? (
        <button type="button" disabled={!placed} onClick={onChoose} className="line-clamp-2 text-start text-xs text-muted-foreground italic enabled:hover:text-foreground">
          {note.quote != null ? <>“<Words text={note.quote} />”</> : t("A place in the picture")}
        </button>
      ) : null}
      <p className="wrap-anywhere whitespace-pre-wrap"><Words text={note.body} /></p>
      {done ? <p className="text-xs text-muted-foreground">{note.resolved_in != null ? t("Done in version {number}", { number: note.resolved_in }) : t("Done by {name}", { name: personName(people, note.resolved_by ?? "") })}</p> : null}
    </li>
  );
}

function FixDialog({ detail, channel, host, onClose }: { detail: ChannelFileDetail; channel: HubChannel; host: FixHost; onClose: () => void }) {
  const [words, setWords] = useState("");
  const [folder, setFolder] = useState(host.folders[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const open = detail.notes.filter((note) => note.resolved_at == null).length;
  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (await host.start(detail.file, channel.name, folder, words.trim())) return onClose();
    } catch (error) {
      setProblem(fileProblem(error));
    }
    setBusy(false);
  };
  const folders = folder === "" || host.folders.includes(folder) ? host.folders : [folder, ...host.folders];
  return (
    <Dialog open onOpenChange={(shown) => !shown && !busy && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Fix with an agent")}</DialogTitle>
          <DialogDescription>{open > 0 ? t("Your agent reads the file and its open notes ({count}), changes it in a session of its own, and asks you before it sends the new version.", { count: open }) : t("Your agent reads the file, changes it in a session of its own, and asks you before it sends the new version.")}</DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-col" onSubmit={(event) => { event.preventDefault(); void start(); }}>
          <DialogPanel>
            <label className="flex flex-col gap-1.5 text-xs font-medium">
              {open > 0 ? t("Anything to add") : t("What to change")}
              <Textarea autoFocus rows={3} maxLength={4000} value={words} onChange={(event) => setWords(event.currentTarget.value)} className="font-normal" />
            </label>
            <div className="flex flex-col gap-1.5 text-xs font-medium">
              {t("Folder the agent works in")}
              <Pick
                label={t("Folder the agent works in")}
                placeholder={t("Choose a folder")}
                value={folder}
                onPick={setFolder}
                options={folders.map((path) => ({ id: path, label: folderName(path) }))}
                footer={<MenuItem onClick={() => void host.pickFolder().then((picked) => picked !== null && setFolder(picked))}>{t("Choose a folder…")}</MenuItem>}
              />
            </div>
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={busy || folder === "" || (open === 0 && words.trim() === "")}>{busy ? <Spinner size="sm" /> : null}{t("Start the agent")}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** Puts a link to the file on a page of the channel, or on a new one: from there it is a part of what agents know. */
function ToContextDialog({ file, channel, at, onAdded, onClose }: { file: ChannelFile; channel: HubChannel; at: number; onAdded: () => void; onClose: () => void }) {
  const [pages, setPages] = useState<ContextEntry[] | null>(null);
  const [page, setPage] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    hub().context({ channel: channel.id }).then((found) => alive && setPages(found), (error: unknown) => alive && setProblem(fileProblem(error)));
    return () => {
      alive = false;
    };
  }, [channel.id, at]);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    const link = fileLink(file.id, file.file.name);
    try {
      if (page === "") await hub().addContext({ channel: channel.id }, { title: file.file.name.slice(0, 120), body: link }, once());
      else {
        // Read again: somebody may have written on it since the list came.
        const now = (await hub().context({ channel: channel.id })).find((entry) => entry.id === page);
        if (now === undefined) throw new Error(t("That page is gone."));
        await hub().changeContext(page, { body: now.body ? `${now.body.trimEnd()}\n\n${link}` : link });
      }
      onAdded();
      onClose();
    } catch (error) {
      setProblem(fileProblem(error));
      setBusy(false);
    }
  };
  const held = pages?.filter((entry) => entry.body?.includes(file.id)) ?? [];
  return (
    <Dialog open onOpenChange={(shown) => !shown && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Add to the channel's context")}</DialogTitle>
          <DialogDescription>{t("The page gets a link that always opens the latest version. Agents find the file with the page.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Pick label={t("Page")} value={page} onPick={setPage} options={[{ id: "", label: t("A new page") }, ...(pages ?? []).map((entry) => ({ id: entry.id, label: entry.title || t("Untitled") }))]} />
          {held.length > 0 ? <p className="text-xs text-muted-foreground">{t("It is already on: {pages}", { pages: held.map((entry) => entry.title || t("Untitled")).join(", ") })}</p> : null}
          {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
          <Button disabled={busy || pages === null} onClick={() => void save()}>{busy ? <Spinner size="sm" /> : null}{t("Add")}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function FileView({ id, channel, people, host, at, contextAt, writable: mayWrite }: { id: string; channel: HubChannel; people: ChatPeople; host: FilesHost; at: number; contextAt: number; writable: boolean }) {
  const { detail, error, set } = useFile(id, at);
  // Deleted while it is on screen: it can still be read, and a note half written can be copied.
  const gone = (error as { status?: number } | null)?.status === 404;
  const writable = mayWrite && !gone;
  // An earlier version to look at; null follows the latest.
  const [shown, setShown] = useState<number | null>(null);
  const [place, setPlace] = useState<Place>(null);
  const [draft, setDraft] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [asking, setAsking] = useState<"fix" | "context" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const file = detail?.file;
  const number = shown ?? file?.version ?? 1;
  const version = detail?.versions.find((item) => item.number === number) ?? detail?.versions[0];
  const latest = file !== undefined && number === file.version;
  const open = useMemo(() => detail?.notes.filter((note) => note.resolved_at == null) ?? [], [detail]);
  const done = detail?.notes.filter((note) => note.resolved_at != null) ?? [];
  useMarks(body, open, chosen);
  const back = (
    <Button size="icon-sm" variant="ghost" className="-ms-2" aria-label={t("Back to the files")} title={t("Back to the files")} onClick={() => host.onOpen(null)}>
      <ArrowLeftIcon />
    </Button>
  );
  if (detail === null || file === undefined || version === undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 py-4">
        {back}
        {error === null ? <ListSkeleton rows={6} /> : <p role="alert" className="text-sm text-muted-foreground">{gone ? t("This file is no longer there.") : fileProblem(error)}</p>}
      </div>
    );
  }
  const act = async (work: () => Promise<ChannelFileDetail | void>, good?: string): Promise<boolean> => {
    setBusy(true);
    setSaid(null);
    try {
      const now = await work();
      if (now) set(now);
      if (good !== undefined) setSaid({ text: good, bad: false });
      return true;
    } catch (failure) {
      setSaid({ text: fileProblem(failure), bad: true });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const addVersion = (picked: File) =>
    act(async () => {
      const stored = await hub().upload(channel.id, (await prepare(picked)).file);
      const now = await hub().addFileVersion(file.id, { attachment: stored.id, baseVersion: file.version });
      setShown(null);
      return now;
    });
  const addNote = async () => {
    if (draft.trim() === "") return;
    const sent = await act(() => hub().addFileNote(file.id, { version: number, body: draft.trim(), ...(place ?? {}) }, once()));
    if (!sent) return;
    setDraft("");
    setPlace(null);
  };
  const view = viewOf(version.file.name, version.file.mime);
  const picture = version.file.kind === "image";
  const takeSelection = () => {
    const selection = window.getSelection();
    const text = selection?.toString().trim() ?? "";
    if (!writable || text === "" || selection === null || !body?.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return;
    setPlace({ quote: text.slice(0, 500) });
  };
  const pins = picture ? (
    <>
      {open.map((note, index) => note.point == null ? null : (
        <button key={note.id} type="button" title={note.body} aria-label={t("Note {number}", { number: index + 1 })} onClick={(event) => { event.stopPropagation(); setChosen(note.id); }} style={{ left: `${note.point.x * 100}%`, top: `${note.point.y * 100}%` }} className={cn("absolute size-5 -translate-1/2 rounded-full border-2 border-background bg-warning text-2xs font-semibold text-background shadow", chosen === note.id && "ring-2 ring-ring")}>
          {index + 1}
        </button>
      ))}
      {place !== null && "point" in place ? <span style={{ left: `${place.point.x * 100}%`, top: `${place.point.y * 100}%` }} className="pointer-events-none absolute size-5 -translate-1/2 rounded-full border-2 border-background bg-primary shadow" /> : null}
    </>
  ) : null;
  const name = personName(people, version.by);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        {back}
        <div className="min-w-40 flex-1">
          <h2 className="truncate text-sm font-semibold" title={version.file.name}><Words text={version.file.name} /></h2>
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            {version.made_by === "agent" ? <BotIcon aria-hidden className="size-3 shrink-0" /> : null}
            {[t("Version {number}", { number }), version.made_by === "agent" ? t("{name}'s agent", { name }) : name, ago(version.at)].join(" · ")}
          </p>
        </div>
        {writable && latest && host.fix !== null ? <Button size="sm" onClick={() => setAsking("fix")}><SparklesIcon /> {t("Fix with an agent")}</Button> : null}
        <Button size="sm" variant="outline" disabled={busy || !writable} onClick={() => void act(() => host.onTell(file), t("A link to the file is in the chat."))}><SendIcon /> {t("Send to the chat")}</Button>
        <Menu>
          <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={t("More")} title={t("More")} />}><EllipsisIcon /></MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => void act(() => saveAttachment(version.file.id, version.file.name))}><DownloadIcon /> {t("Download")}</MenuItem>
            {writable ? (
              <>
                <MenuItem onClick={() => picker.current?.click()}><UploadIcon /> {t("Upload a new version")}</MenuItem>
                <MenuItem onClick={() => setAsking("context")}><BookPlusIcon /> {t("Add to the channel's context")}</MenuItem>
                {file.created_by === people.me || people.manages ? (
                  <>
                    <MenuSeparator />
                    <MenuItem variant="destructive" onClick={() => setAsking("delete")}><Trash2Icon /> {t("Delete file")}</MenuItem>
                  </>
                ) : null}
              </>
            ) : null}
          </MenuPopup>
        </Menu>
        <input ref={picker} type="file" hidden onChange={(event) => { const picked = event.currentTarget.files?.[0]; if (picked) void addVersion(picked); event.currentTarget.value = ""; }} />
      </div>
      {said !== null ? (
        <p role={said.bad ? "alert" : "status"} className={cn("flex items-center gap-2 px-4 py-1.5 text-xs", said.bad ? "bg-error-surface text-destructive-foreground" : "bg-muted")}>
          <span className="flex-1">{said.text}</span>
          <button type="button" className="underline" onClick={() => setSaid(null)}>{t("Dismiss")}</button>
        </p>
      ) : null}
      {gone ? <p role="alert" className="bg-error-surface px-4 py-1.5 text-destructive-foreground text-xs">{t("This file is no longer there.")}</p> : null}
      {!latest ? (
        <p className="flex items-center gap-2 bg-muted px-4 py-1.5 text-xs">
          <span className="flex-1">{t("This is version {number}. The latest is version {latest}.", { number, latest: file.version })}</span>
          <button type="button" className="underline" onClick={() => setShown(null)}>{t("Show the latest")}</button>
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 phone:flex-col phone:overflow-y-auto">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col phone:min-h-[60vh]" onMouseUp={takeSelection} onKeyUp={takeSelection}>
          <FileBody file={version.file} ref={setBody} overlay={pins} onPoint={writable && picture ? (point) => { setPlace({ point }); field.current?.focus(); } : undefined} />
        </div>
        <aside aria-label={t("Notes and versions")} className="flex w-80 shrink-0 flex-col gap-6 overflow-y-auto border-s p-4 phone:w-full phone:border-s-0 phone:border-t">
          <Section title={t("Notes")}>
            {open.length > 0 ? (
              <ul className="flex flex-col gap-2">
                {open.map((note) => <Note key={note.id} note={note} people={people} writable={writable} chosen={chosen === note.id} onChoose={() => setChosen(note.id)} onDone={(resolved) => void act(() => hub().resolveFileNote(file.id, note.id, resolved))} onDelete={() => void act(() => hub().deleteFileNote(file.id, note.id))} />)}
              </ul>
            ) : <p className="text-sm text-muted-foreground">{t("No open notes.")}</p>}
            {writable ? (
              <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void addNote(); }}>
                {place !== null ? (
                  <p className="flex items-start gap-1 rounded-md bg-muted px-2 py-1.5 text-xs">
                    <span className="line-clamp-3 min-w-0 flex-1 wrap-anywhere">{"quote" in place ? `“${place.quote}”` : t("A place in the picture")}</span>
                    <Button type="button" size="icon-xs" variant="ghost" aria-label={t("About the whole file")} title={t("About the whole file")} onClick={() => setPlace(null)}><XIcon /></Button>
                  </p>
                ) : null}
                <Textarea ref={field} rows={2} maxLength={2000} aria-label={t("New note")} placeholder={picture ? t("Write a note. Click the picture to point at a place.") : view === "text" || view === "markdown" ? t("Write a note. Select words to say what it is about.") : t("Write a note")} value={draft} onChange={(event) => setDraft(event.currentTarget.value)} />
                <Button type="submit" size="sm" variant="outline" className="self-start" disabled={busy || draft.trim() === ""}>{t("Add a note")}</Button>
              </form>
            ) : null}
            {done.length > 0 ? (
              <>
                <button type="button" aria-expanded={showDone} className="self-start text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => setShowDone((now) => !now)}>{t("Done: {count}", { count: done.length })}</button>
                {showDone ? <ul className="flex flex-col gap-2">{done.map((note) => <Note key={note.id} note={note} people={people} writable={writable} chosen={false} onChoose={() => undefined} onDone={(resolved) => void act(() => hub().resolveFileNote(file.id, note.id, resolved))} onDelete={() => void act(() => hub().deleteFileNote(file.id, note.id))} />)}</ul> : null}
              </>
            ) : null}
          </Section>
          <Section title={t("Versions")}>
            <ol className="flex flex-col">
              {detail.versions.map((item) => {
                const who = personName(people, item.by);
                return (
                  <li key={item.number}>
                    <button type="button" aria-current={item.number === number} onClick={() => setShown(item.number === file.version ? null : item.number)} className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring", item.number === number && "bg-muted")}>
                      <span className="shrink-0 font-medium tabular-nums">{t("v{number}", { number: item.number })}</span>
                      {item.made_by === "agent" ? <BotIcon aria-label={t("Made by an agent")} className="size-3.5 shrink-0 text-muted-foreground" /> : null}
                      <span className="min-w-0 flex-1 truncate">{who}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{ago(item.at)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </Section>
        </aside>
      </div>
      {asking === "fix" && host.fix !== null ? <FixDialog detail={detail} channel={channel} host={host.fix} onClose={() => setAsking(null)} /> : null}
      {asking === "context" ? <ToContextDialog file={file} channel={channel} at={contextAt} onAdded={() => setSaid({ text: t("The file is on a page of the channel."), bad: false })} onClose={() => setAsking(null)} /> : null}
      <ConfirmDelete
        open={asking === "delete"}
        title={t("Delete this file?")}
        description={t("“{name}” goes for good, with all its versions and notes.", { name: file.file.name })}
        action={t("Delete file")}
        onConfirm={async () => {
          await hub().deleteFile(file.id).catch((failure: unknown) => {
            throw new Error(fileProblem(failure));
          });
          host.onOpen(null);
        }}
        onClose={() => setAsking(null)}
      />
    </div>
  );
}
