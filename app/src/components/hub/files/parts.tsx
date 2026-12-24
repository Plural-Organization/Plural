// What the file screens share: the way to a file from anywhere, and what a refusal means.
import { DaemonError, HubError } from "@plural/client";
import { FileTextIcon } from "lucide-react";
import { createContext, use } from "react";
import { t } from "~/i18n";
import type { AskedFile, NamedFile } from "~/lib/files";
import { reason } from "~/platform";

export interface TeamFiles {
  /** Opens a file in its channel. */
  open: (file: string) => void;
  /** Changes when a file of the organization on screen has. */
  at: number;
  /** The channel a session is shown in, if any. */
  channelOf: (room: string) => string | null;
}

/** Null where there is no organization to show files of. */
export const TeamFilesContext = createContext<TeamFiles | null>(null);

const SAID: Record<string, string> = {
  file_changed: "Somebody added a version meanwhile. Look at it first.",
  file_in_use: "A message, a page or a task still has this file. Take it away there first.",
  too_many_versions: "This file has as many versions as it can keep.",
  too_many_notes: "This file has as many notes as it can hold.",
  attachments_unavailable: "This Plural server does not keep files.",
  channel_archived: "This channel is archived",
};

export function fileProblem(error: unknown): string {
  const said = SAID[error instanceof HubError || error instanceof DaemonError ? error.code : ""];
  return said === undefined ? t(reason(error)) : t(said);
}

/** A link to a file, in a message. */
export function FileLinkButton({ id, name }: { id: string; name: string }) {
  const files = use(TeamFilesContext);
  const inside = <><FileTextIcon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{name.replace(/^📎\s*/u, "")}</span></>;
  const look = "inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/40 px-1.5 py-px align-middle font-medium";
  if (files === null) return <span className={look}>{inside}</span>;
  return <button type="button" onClick={() => files.open(id)} className={`${look} text-primary outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring`}>{inside}</button>;
}

/** What an agent asks to send, before it goes: the file on this computer, and how to look at it. */
export function AskedFileCard({ asked, onLook }: { asked: AskedFile; onLook: (() => void) | null }) {
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-foreground/[0.08] bg-background/60 px-3 py-2 text-sm">
      <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block font-mono text-xs wrap-anywhere">{asked.path}</span>
        {asked.answers > 0 ? <span className="block text-xs text-muted-foreground">{t("Closes notes: {count}", { count: asked.answers })}</span> : null}
      </span>
      {onLook !== null ? <button type="button" onClick={onLook} className="shrink-0 rounded-sm text-xs font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">{t("Look at it")}</button> : null}
    </div>
  );
}

/** A file an agent sent, with the way to it. */
export function SentFile({ file }: { file: NamedFile }) {
  const files = use(TeamFilesContext);
  const inside = (
    <>
      <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" title={file.name}>{file.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{t("Version {number} in #{channel}", { number: file.version, channel: file.channel })}</span>
      </span>
    </>
  );
  if (files === null) return <div className="flex max-w-xl items-center gap-2.5 rounded-xl border px-3 py-2 text-sm">{inside}</div>;
  return (
    <button type="button" onClick={() => files.open(file.id)} className="flex w-full max-w-xl items-center gap-2.5 rounded-xl border px-3 py-2 text-start text-sm outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
      {inside}
      <span className="shrink-0 text-xs font-medium">{t("Open")}</span>
    </button>
  );
}
