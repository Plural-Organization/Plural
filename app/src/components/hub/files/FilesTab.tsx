// The files of a channel (ADR 0062): what people sent and what agents made, in one list, and one of them open with its
// versions and the team's notes on it.
import type { ChannelFile, HubChannel } from "@plural/client";
import { BotIcon, FilesIcon, MessageSquareTextIcon, SearchIcon, UploadIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { viewOf } from "~/lib/taskFiles";
import { useOpened } from "~/lib/analytics";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { prepare } from "~/state/attachments";
import { useFileList } from "~/state/files";
import { hub } from "~/state/hub";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ListSkeleton } from "../../ui/skeleton";
import { Spinner } from "../../ui/spinner";
import { ago } from "../ChannelBlock";
import type { ChatPeople } from "../ChannelChat";
import { takesFiles } from "../tasks/TaskFiles";
import { personName, Words } from "../tasks/parts";
import { ICONS, Thumbnail } from "./FileBody";
import { FileView, type FixHost } from "./FileView";
import { fileProblem } from "./parts";

export interface FilesHost {
  /** Starts a session of this person's agent on a file. Null where no session can start. */
  fix: FixHost | null;
  /** The file on screen, by its id. */
  open: string | null;
  onOpen: (file: string | null) => void;
  /** Says in the channel's chat where the file is. */
  onTell: (file: ChannelFile) => Promise<void>;
}

/** Where a file came from, in a few words. */
export function sourceText(file: ChannelFile): string {
  const { kind, title } = file.source;
  if (kind === "chat") return title ? t("from the topic {title}", { title }) : t("from the chat");
  if (kind === "task") return t("from the task “{title}”", { title: title ?? "" });
  if (kind === "page") return title ? t("on the page “{title}”", { title }) : t("on a page");
  if (kind === "session") return title ? t("from the session “{title}”", { title }) : t("from a session");
  return t("added here");
}

function Row({ file, people, onOpen }: { file: ChannelFile; people: ChatPeople; onOpen: () => void }) {
  const Icon = ICONS[viewOf(file.file.name, file.file.mime)];
  const notes = file.open_notes ?? 0;
  const name = personName(people, file.updated_by);
  return (
    <li className="relative flex items-center gap-3 border-t px-4 py-3 first:border-t-0 hover:bg-muted/40 phone:px-3">
      <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground [&>svg]:size-4">{file.file.kind === "image" ? <Thumbnail id={file.file.id} /> : <Icon />}</span>
      <div className="min-w-0 flex-1">
        <button type="button" title={file.file.name} onClick={onOpen} className="block max-w-full truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">
          <Words text={file.file.name} />
        </button>
        <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          {file.made_by === "agent" ? <BotIcon aria-hidden className="size-3 shrink-0" /> : null}
          <span className="truncate">{[file.made_by === "agent" ? t("{name}'s agent", { name }) : name, sourceText(file)].join(" · ")}</span>
        </p>
      </div>
      {notes > 0 ? (
        <span title={t("Open notes")} aria-label={t("Open notes: {count}", { count: notes })} className="flex shrink-0 items-center gap-1 text-xs font-medium text-warning-foreground tabular-nums">
          <MessageSquareTextIcon className="size-3.5" /> {notes}
        </span>
      ) : null}
      {file.version > 1 ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t("v{number}", { number: file.version })}</span> : null}
      <span className="w-28 shrink-0 truncate text-end text-xs text-muted-foreground phone:hidden">{ago(file.updated_at)}</span>
    </li>
  );
}

export function FilesTab({ channel, people, host, at, contextAt, writable }: { channel: HubChannel; people: ChatPeople; host: FilesHost; at: number; contextAt: number; writable: boolean }) {
  useOpened("files");
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  const [madeBy, setMadeBy] = useState<"agent" | "person" | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setWords(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const list = useFileList(channel.id, { ...(words === "" ? {} : { query: words }), ...(madeBy === null ? {} : { madeBy }) }, at);
  const add = async (picked: File[]) => {
    if (busy || picked.length === 0) return;
    setBusy(true);
    setProblem(null);
    for (const file of picked) {
      try {
        const stored = await hub().upload(channel.id, (await prepare(file)).file);
        await hub().addFile(channel.id, stored.id);
      } catch (error) {
        setProblem(fileProblem(error));
      }
    }
    setBusy(false);
    list.refresh();
  };
  if (host.open !== null) return <FileView key={host.open} id={host.open} channel={channel} people={people} host={host} at={at} contextAt={contextAt} writable={writable} />;
  const filtered = words !== "" || madeBy !== null;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" {...(writable ? takesFiles((picked) => void add(picked)) : {})}>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-6 py-6 phone:px-3 phone:py-4">
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t("Who made it")} className="flex gap-1.5">
            {([[null, t("All")], ["agent", t("Made by agents")], ["person", t("Added by people")]] as const).map(([id, label]) => (
              <Button key={label} size="sm" variant={madeBy === id ? "secondary" : "ghost"} aria-pressed={madeBy === id} onClick={() => setMadeBy(id)}>
                {label}
              </Button>
            ))}
          </div>
          <div className="relative min-w-44 flex-1">
            <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 z-1 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" className="[&_input]:ps-8" aria-label={t("Find a file by its name")} placeholder={t("Find a file by its name")} value={typed} onChange={(event) => setTyped(event.currentTarget.value)} />
          </div>
          {writable ? (
            <>
              <input ref={input} type="file" multiple hidden onChange={(event) => { void add([...(event.currentTarget.files ?? [])]); event.currentTarget.value = ""; }} />
              <Button disabled={busy} onClick={() => input.current?.click()}>
                {busy ? <Spinner size="sm" /> : <UploadIcon />} {t("Add a file")}
              </Button>
            </>
          ) : null}
        </div>
        {problem !== null ? <p role="alert" className="rounded-lg bg-error-surface px-3 py-1.5 text-xs text-destructive-foreground">{problem}</p> : null}
        {list.error !== null ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
            <span className="flex-1">{t("The files did not load: {reason}", { reason: t(reason(list.error)) })}</span>
            <Button size="sm" variant="outline" onClick={list.refresh}>{t("Try again")}</Button>
          </div>
        ) : null}
        {list.items === null ? (
          list.error === null ? <ListSkeleton rows={6} /> : null
        ) : list.items.length === 0 ? (
          <div className={cn("flex flex-col items-center gap-2 px-6 py-10 text-center", !filtered && "rounded-xl border border-dashed")}>
            {filtered ? <p className="text-sm text-muted-foreground">{t("Nothing found")}</p> : (
              <>
                <FilesIcon className="size-8 text-muted-foreground" />
                <p className="text-sm font-medium">{t("No files yet")}</p>
                <p className="max-w-md text-sm text-muted-foreground">{t("Files sent in the chat and put on tasks come here by themselves. Drop one here to add it, or ask your agent to send its result to the channel.")}</p>
              </>
            )}
          </div>
        ) : (
          <ul className="overflow-hidden rounded-xl border">{list.items.map((file) => <Row key={file.id} file={file} people={people} onOpen={() => host.onOpen(file.id)} />)}</ul>
        )}
        {list.more !== null ? <Button size="sm" variant="ghost" className="self-start" onClick={list.more}>{t("Show more")}</Button> : null}
        {list.items !== null && !filtered ? <p className="text-xs text-muted-foreground">{t("Agents open these files when asked. What every agent has to know belongs on the channel's pages.")}</p> : null}
      </div>
    </div>
  );
}
