// How attachments look: pictures in a grid that opens full size, a voice message with its waveform,
// a file as a card to save; and, before sending, the tray of what goes with the message.
import { DownloadIcon, FileIcon, FileTextIcon, MicIcon, PauseIcon, PlayIcon, SendHorizontalIcon, Trash2Icon, XIcon } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import type { Attachment } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { clock, sizeOf, squeeze, useAttachment, type Pending, type Recording } from "~/state/attachments";
import { TeamFilesContext } from "./files/parts";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Spinner } from "../ui/spinner";

function Wave({ levels, played, className }: { levels: readonly number[]; played: number; className?: string }) {
  const bars = levels.length > 0 ? levels : Array.from({ length: 32 }, () => 8);
  return (
    <span aria-hidden className={cn("flex h-8 items-center gap-[2px]", className)}>
      {bars.map((level, index) => (
        <span key={index} className={cn("w-[3px] shrink-0 rounded-full transition-colors", index / bars.length < played ? "bg-primary" : "bg-muted-foreground/45")} style={{ height: `${Math.max(12, level)}%` }} />
      ))}
    </span>
  );
}

/** Plays a voice message from `url`; the waveform shows how far it has played, and a click seeks. */
export function VoicePlayer({ url, waveform, duration }: { url: string | null; waveform: readonly number[]; duration: number }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const length = duration || audio.current?.duration || 0;
  return (
    <div className="flex w-[19rem] max-w-full items-center gap-3 rounded-2xl border bg-muted/40 py-2 ps-2 pe-4">
      <button
        type="button"
        disabled={url === null}
        aria-label={playing ? t("Pause") : t("Play voice message")}
        onClick={() => {
          const el = audio.current;
          if (el === null) return;
          if (el.paused) void el.play();
          else el.pause();
        }}
        className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform active:scale-95 disabled:opacity-50"
      >
        {url === null ? <Spinner size="sm" /> : playing ? <PauseIcon className="size-4 fill-current" /> : <PlayIcon className="size-4 translate-x-px fill-current" />}
      </button>
      <button
        type="button"
        aria-label={t("Seek")}
        className="min-w-0 flex-1"
        onClick={(event) => {
          const el = audio.current;
          if (el === null || !length) return;
          const box = event.currentTarget.getBoundingClientRect();
          el.currentTime = ((event.clientX - box.left) / box.width) * length;
          setAt(el.currentTime);
        }}
      >
        <Wave levels={squeeze([...waveform], 40)} played={length ? at / length : 0} className="w-full overflow-hidden" />
      </button>
      <span className="w-9 shrink-0 text-end text-2xs tabular-nums text-muted-foreground">{clock(playing || at > 0 ? at : length)}</span>
      {url !== null ? (
        <audio
          ref={audio}
          src={url}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setAt(0);
          }}
          onTimeUpdate={(event) => setAt(event.currentTarget.currentTime)}
        />
      ) : null}
    </div>
  );
}

function Picture({ item, single, onOpen }: { item: Attachment; single: boolean; onOpen: (url: string) => void }) {
  const { url, error } = useAttachment(item.id);
  const ratio = item.width && item.height ? item.width / item.height : 4 / 3;
  return (
    <button
      type="button"
      disabled={url === null}
      onClick={() => url && onOpen(url)}
      aria-label={item.name}
      className={cn("relative overflow-hidden rounded-lg bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring", single ? "max-h-80 max-w-[min(26rem,100%)]" : "aspect-square w-full")}
      style={single ? { aspectRatio: ratio, width: Math.min(416, (item.width ?? 416) / (window.devicePixelRatio > 1 ? 2 : 1)) } : undefined}
    >
      {url ? <img src={url} alt={item.name} className="size-full object-cover" loading="lazy" /> : null}
      {url === null && !error ? <Spinner className="absolute inset-0 m-auto" /> : null}
      {error ? <span className="absolute inset-0 flex items-center justify-center text-2xs text-muted-foreground">{t("Could not load")}</span> : null}
    </button>
  );
}

function FileCard({ item }: { item: Attachment }) {
  const files = use(TeamFilesContext);
  const { url } = useAttachment(item.id);
  const text = item.mime.startsWith("text/") || item.mime === "application/json" || item.mime === "application/pdf";
  const Icon = text ? FileTextIcon : FileIcon;
  return (
    <div className="flex w-[22rem] max-w-full items-center gap-3 rounded-xl border bg-muted/40 px-3 py-2.5">
      <Icon className="size-8 shrink-0 text-primary" strokeWidth={1.5} />
      <span className="min-w-0 flex-1">
        {files === null ? <span className="block truncate text-sm font-medium text-primary">{item.name}</span> : (
          <button type="button" title={t("Open {name}", { name: item.name })} onClick={() => files.open(item.id)} className="block max-w-full truncate rounded-sm text-start text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">{item.name}</button>
        )}
        <span className="block text-2xs text-muted-foreground">{sizeOf(item.size)}</span>
      </span>
      {url ? (
        <Button size="icon-sm" variant="ghost" title={t("Download")} aria-label={t("Download {name}", { name: item.name })} render={<a href={url} download={item.name} />}>
          <DownloadIcon />
        </Button>
      ) : (
        <Spinner size="sm" />
      )}
    </div>
  );
}

function Voice({ item }: { item: Attachment }) {
  const { url } = useAttachment(item.id);
  return <VoicePlayer url={url} waveform={item.waveform ?? []} duration={item.duration_s ?? 0} />;
}

/** A message's attachments: pictures first in a grid, then voice messages and files. */
export function Attachments({ items }: { items: readonly Attachment[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const pictures = items.filter((item) => item.kind === "image");
  const rest = items.filter((item) => item.kind !== "image");
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {pictures.length > 0 ? (
        <div className={cn("grid max-w-[26rem] gap-1", pictures.length === 1 ? "grid-cols-1" : pictures.length === 2 || pictures.length === 4 ? "grid-cols-2" : "grid-cols-3")}>
          {pictures.map((item) => (
            <Picture key={item.id} item={item} single={pictures.length === 1} onOpen={setOpen} />
          ))}
        </div>
      ) : null}
      {rest.map((item) => (item.kind === "audio" ? <Voice key={item.id} item={item} /> : <FileCard key={item.id} item={item} />))}
      <Dialog open={open !== null} onOpenChange={(shown) => !shown && setOpen(null)}>
        <DialogPopup className="max-w-[92vw] border-0 bg-transparent p-0 shadow-none" showCloseButton={false}>
          {open ? <img src={open} alt="" className="max-h-[88vh] max-w-[92vw] rounded-lg object-contain" onClick={() => setOpen(null)} /> : null}
        </DialogPopup>
      </Dialog>
    </div>
  );
}

/** What goes with the next message, each with a way to take it out. */
export function PendingTray({ items, onRemove }: { items: readonly Pending[]; onRemove: (key: string) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="flex gap-2 overflow-x-auto border-b px-3 pt-3 pb-2.5">
      {items.map((item) => (
        <div key={item.key} className="group/pending relative flex w-36 shrink-0 flex-col gap-1.5 rounded-lg bg-background/60 p-1.5">
          {item.file.kind === "image" && item.preview ? (
            <img src={item.preview} alt="" className="h-24 w-full rounded-md object-cover" />
          ) : (
            <span className="flex h-24 w-full items-center justify-center rounded-md bg-muted">{item.file.kind === "audio" ? <MicIcon className="size-8 text-primary" /> : <FileIcon className="size-8 text-primary" />}</span>
          )}
          <span className="truncate px-0.5 text-2xs">{item.file.kind === "audio" && item.file.durationS !== undefined ? `${t("Voice message")} · ${clock(item.file.durationS)}` : item.file.name}</span>
          <button type="button" aria-label={t("Remove {name}", { name: item.file.name })} onClick={() => onRemove(item.key)} className="absolute -end-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full border bg-popover text-muted-foreground shadow-sm hover:text-destructive-foreground">
            <XIcon className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** The composer while a voice message records: its live waveform and time, drop or send. */
export function RecordingBar({ recording, onCancel, onDone }: { recording: Recording; onCancel: () => void; onDone: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 100);
    return () => clearInterval(timer);
  }, []);
  const levels = recording.levels().slice(-56);
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <Button size="icon-sm" variant="ghost" aria-label={t("Discard voice message")} title={t("Discard voice message")} onClick={onCancel}>
        <Trash2Icon />
      </Button>
      <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-destructive" />
      <span className="w-10 text-xs tabular-nums">{clock(recording.elapsed())}</span>
      <Wave levels={levels} played={1} className="min-w-0 flex-1 justify-end overflow-hidden" />
      <Button size="icon-sm" aria-label={t("Send voice message")} title={t("Send voice message")} onClick={onDone}>
        <SendHorizontalIcon />
      </Button>
    </div>
  );
}
