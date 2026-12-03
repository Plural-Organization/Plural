// The files riding along with the next prompt, above the text: a thumbnail for a picture, a
// file glyph otherwise, and what is happening to each.
import { AlertCircleIcon, FileTextIcon, RotateCwIcon, XIcon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { megabytes, type Attachment } from "~/session/useAttachments";
import { Spinner } from "../ui/spinner";

interface AttachmentTrayProps {
  items: Attachment[];
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
}

export function AttachmentTray({ items, onRemove, onRetry }: AttachmentTrayProps) {
  if (items.length === 0) return null;
  return (
    <ul className="flex items-end gap-2 overflow-x-auto px-3 pt-3 pb-0.5" aria-label={t("Attached files")}>
      {items.map((item) =>
        item.image && item.preview ? (
          <Picture key={item.key} item={item} onRemove={() => onRemove(item.key)} onRetry={() => onRetry(item.key)} />
        ) : (
          <Chip key={item.key} item={item} onRemove={() => onRemove(item.key)} onRetry={() => onRetry(item.key)} />
        ),
      )}
    </ul>
  );
}

/** A picture as a thumbnail, as Claude.ai and ChatGPT show one before it is sent. */
function Picture({ item, onRemove, onRetry }: { item: Attachment; onRemove: () => void; onRetry: () => void }) {
  const failed = item.status === "error";
  const busy = item.status === "reading" || item.status === "uploading";
  const note = failed ? (item.error ?? t("Upload failed")) : busy ? t("Uploading…") : `${item.name} · ${megabytes(item.size)}`;
  return (
    <li className="group/pic relative size-14 shrink-0 animate-step-in" title={failed ? `${item.name}: ${note}` : note}>
      <span className={cn("relative block size-full overflow-hidden rounded-xl bg-foreground/[0.045] ring-1 ring-inset ring-foreground/10", failed && "ring-destructive/40")}>
        <img src={item.preview!} alt={item.name} className={cn("size-full object-cover transition-opacity duration-300", (busy || failed) && "opacity-50")} />
        {busy ? (
          <span className="absolute inset-0 flex items-center justify-center" aria-label={note}>
            <Spinner size="sm" />
          </span>
        ) : null}
        {failed ? (
          item.sha256 !== "" ? (
            <button type="button" onClick={onRetry} className="absolute inset-0 flex items-center justify-center bg-background/55 text-destructive-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t("Try again")} title={note}>
              <RotateCwIcon className="size-4" />
            </button>
          ) : (
            <span className="absolute inset-0 flex items-center justify-center bg-background/55" aria-label={note}>
              <AlertCircleIcon className="size-4 text-destructive-foreground" />
            </span>
          )
        ) : null}
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="absolute -end-1.5 -top-1.5 rounded-full bg-background p-1 text-muted-foreground shadow-sm ring-1 ring-foreground/12 outline-none transition-[color,scale] duration-200 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.94]"
        aria-label={t("Remove {name}", { name: item.name })}
      >
        <XIcon className="size-3" />
      </button>
    </li>
  );
}

function Chip({ item, onRemove, onRetry }: { item: Attachment; onRemove: () => void; onRetry: () => void }) {
  const failed = item.status === "error";
  const busy = item.status === "reading" || item.status === "uploading";
  const note = failed ? item.error ?? t("Upload failed") : item.status === "reading" ? t("Reading…") : item.status === "uploading" ? t("Uploading…") : megabytes(item.size);
  return (
    <li
      className={cn(
        "group/chip relative flex h-12 max-w-56 shrink-0 animate-step-in items-center gap-2.5 rounded-xl bg-foreground/[0.045] py-1.5 ps-1.5 pe-7 ring-1 ring-inset ring-foreground/8",
        failed && "bg-destructive/6 ring-destructive/30",
      )}
      title={failed ? `${item.name}: ${note}` : item.name}
    >
      <span className="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-background/60">
        {item.preview ? <img src={item.preview} alt="" className={cn("size-full object-cover transition-opacity duration-300", busy && "opacity-50")} /> : <FileTextIcon className="size-4 text-muted-foreground" />}
        {busy ? (
          <span className="absolute inset-0 flex items-center justify-center">
            <Spinner size="sm" />
          </span>
        ) : null}
        {failed ? (
          <span className="absolute inset-0 flex items-center justify-center bg-background/55">
            <AlertCircleIcon className="size-4 text-destructive-foreground" />
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-xs font-medium text-foreground">{item.name}</span>
        <span className={cn("truncate text-[11px] tabular-nums", failed ? "text-destructive-foreground" : "text-muted-foreground")}>{note}</span>
      </span>
      {failed && item.sha256 !== "" ? (
        <button type="button" onClick={onRetry} className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground" aria-label={t("Try again")} title={t("Try again")}>
          <RotateCwIcon className="size-3" />
        </button>
      ) : null}
      <button
        type="button"
        onClick={onRemove}
        className="absolute end-1 top-1 rounded-md p-1 text-muted-foreground opacity-70 transition-[opacity,background-color,color] hover:bg-foreground/8 hover:text-foreground hover:opacity-100 focus-visible:opacity-100"
        aria-label={t("Remove {name}", { name: item.name })}
      >
        <XIcon className="size-3" />
      </button>
    </li>
  );
}
