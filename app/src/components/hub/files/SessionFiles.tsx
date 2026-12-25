// What a session shows of the team's files (ADR 0062): which channel they are from, and that one its agent read has a newer version since.
import type { FeedItem } from "@plural/client";
import { FileClockIcon } from "lucide-react";
import { use, useEffect, useMemo, useState } from "react";
import { t } from "~/i18n";
import { openedFiles, type NamedFile } from "~/lib/files";
import { hub } from "~/state/hub";
import { ComposerBanner } from "../../chat/ComposerBanner";
import { Button } from "../../ui/button";
import { TeamFilesContext } from "./parts";

const FOLLOWED = 3;

/** The channel whose files a session can name: where it is shown, or its task's, or that of the file its agent opened last. */
export function sessionChannel(shown: string | null, task: string | null, opened: readonly NamedFile[]): string | null {
  return shown ?? task ?? opened[0]?.channelId ?? null;
}

const openedIn = (items: readonly FeedItem[]) => openedFiles(items.flatMap((item) => (item.kind === "tool" && item.status === "ok" ? [{ name: item.call.name, output: item.output }] : [])));

export function useFilesChannel(room: string, items: readonly FeedItem[], active: boolean): string | null {
  const files = use(TeamFilesContext);
  const task = files?.taskOf(room) ?? null;
  const [found, setFound] = useState<{ task: string; channel: string } | null>(null);
  const wanted = active && files?.channelOf(room) == null ? task : null;
  useEffect(() => {
    if (wanted === null) return;
    let alive = true;
    // A task that is gone has no files to offer.
    void hub().task(wanted).then((read) => alive && setFound({ task: wanted, channel: read.channel_id }), () => undefined);
    return () => {
      alive = false;
    };
  }, [wanted]);
  if (files === null || !active) return null;
  return sessionChannel(files.channelOf(room), found !== null && found.task === task ? found.channel : null, openedIn(items));
}

export interface NewerFile {
  file: NamedFile;
  latest: number;
}

/** The files this session's agent opened last that have a newer version now. */
export function useNewerFiles(items: readonly FeedItem[], active: boolean): NewerFile[] {
  const files = use(TeamFilesContext);
  const key = JSON.stringify(openedIn(items).slice(0, FOLLOWED));
  const [latest, setLatest] = useState<Record<string, number>>({});
  const at = files?.at ?? null;
  useEffect(() => {
    if (at === null || !active) return;
    let alive = true;
    for (const { id } of JSON.parse(key) as NamedFile[]) {
      // A file that is gone, or a hub that is away, says nothing here.
      void hub().file(id).then(({ file }) => alive && setLatest((was) => ({ ...was, [id]: file.version })), () => undefined);
    }
    return () => {
      alive = false;
    };
  }, [key, at, active]);
  return useMemo(() => (JSON.parse(key) as NamedFile[]).flatMap((file) => ((latest[file.id] ?? 0) > file.version ? [{ file, latest: latest[file.id]! }] : [])), [key, latest]);
}

export function NewerFileBanners({ newer, onAgain }: { newer: NewerFile[]; onAgain: ((file: NewerFile) => void) | null }) {
  const files = use(TeamFilesContext);
  const [quiet, setQuiet] = useState<Record<string, number>>({});
  return newer
    .filter(({ file, latest }) => quiet[file.id] !== latest)
    .map((item) => (
      <ComposerBanner.Attachment key={item.file.id}>
        <ComposerBanner.Root density="comfortable" variant="warning">
          <ComposerBanner.Row layout="wrap-actions">
            <ComposerBanner.Icon className="text-warning-foreground"><FileClockIcon /></ComposerBanner.Icon>
            <ComposerBanner.Content className="flex-col items-start gap-0 py-0.5">
              <span className="text-foreground wrap-anywhere">{t("{name} changed after the agent read it", { name: item.file.name })}</span>
              <span className="text-muted-foreground">{t("The agent knows version {number}. The latest is version {latest}.", { number: item.file.version, latest: item.latest })}</span>
            </ComposerBanner.Content>
            <ComposerBanner.Actions>
              <Button size="xs" variant="ghost-muted" onClick={() => setQuiet((was) => ({ ...was, [item.file.id]: item.latest }))}>{t("Dismiss")}</Button>
              {files !== null ? <Button size="xs" variant="outline" onClick={() => files.open(item.file.id)}>{t("Open")}</Button> : null}
              {onAgain !== null ? <Button size="xs" onClick={() => { onAgain(item); setQuiet((was) => ({ ...was, [item.file.id]: item.latest })); }}>{t("Read it again")}</Button> : null}
            </ComposerBanner.Actions>
          </ComposerBanner.Row>
        </ComposerBanner.Root>
      </ComposerBanner.Attachment>
    ));
}
