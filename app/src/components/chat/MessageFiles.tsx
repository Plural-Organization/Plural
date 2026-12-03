// The files a prompt carried, shown on the message as Claude.ai and ChatGPT do: pictures as
// rounded thumbnails that open full size, anything else as a file card with its size.
import { FileTextIcon, ImageOffIcon, XIcon } from "lucide-react";
import { useEffect } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Skeleton } from "../ui/skeleton";
import { megabytes } from "~/session/useAttachments";

export interface FileRef {
  id: string;
  name: string;
  size: number | null;
  /** Named like a picture; the host decides by its bytes. */
  image: boolean;
  /** Its object URL, once the bytes are here. */
  url: string | null;
  /** The host would not hand it out. */
  missing: boolean;
}

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

export function looksLikePicture(name: string): boolean {
  return PICTURE.test(name);
}

/** The pictures of a message that can be opened. */
export function shownPictures(files: FileRef[]): FileRef[] {
  return files.filter((file) => file.image && !file.missing);
}

export function MessageFiles({ files, mine, onOpen, onFetch, onRemove, compact = false, className }: { files: FileRef[]; mine: boolean; onOpen?: (id: string) => void; onFetch: (id: string) => void; onRemove?: (id: string) => void; compact?: boolean; className?: string }) {
  const pictures = shownPictures(files);
  const others = files.filter((file) => !pictures.includes(file));
  const wanted = pictures.filter((file) => file.url === null).map((file) => file.id).join();
  useEffect(() => {
    if (wanted !== "") wanted.split(",").forEach(onFetch);
  }, [wanted]);
  if (files.length === 0) return null;
  const single = pictures.length === 1 && !compact;
  return (
    <div className={cn("flex max-w-[80%] flex-col gap-1.5", mine ? "items-end" : "items-start ms-6.5", className)}>
      {pictures.length > 0 ? (
        <ul className={cn("flex flex-wrap gap-1.5", mine && "justify-end")} aria-label={t("Pictures")}>
          {pictures.map((file) => (
            <li key={file.id} className="group/pic relative">
              <button
                type="button"
                onClick={() => onOpen?.(file.id)}
                disabled={onOpen === undefined || file.url === null}
                aria-busy={file.url === null}
                aria-label={file.url === null ? t("Loading {name}", { name: file.name }) : t("Open {name}", { name: file.name })}
                title={file.name}
                className={cn(
                  "block overflow-hidden rounded-xl bg-foreground/[0.045] outline-none ring-1 ring-inset ring-foreground/10 transition-[scale,box-shadow] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] focus-visible:ring-2 focus-visible:ring-ring enabled:hover:ring-foreground/20 enabled:active:scale-[0.98] disabled:cursor-default",
                  single ? "max-w-72" : "size-28",
                  file.url === null && (single ? "h-40 w-56" : ""),
                )}
              >
                {file.url !== null ? (
                  <img src={file.url} alt={file.name} draggable={false} decoding="async" className={cn("block animate-step-in", single ? "max-h-60 w-auto max-w-full object-contain" : "size-full object-cover")} />
                ) : (
                  <Skeleton className="size-full rounded-none" />
                )}
              </button>
              {onRemove ? <RemoveButton name={file.name} onClick={() => onRemove(file.id)} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {others.length > 0 ? (
        <ul className={cn("flex flex-wrap gap-1.5", mine && "justify-end")} aria-label={t("Attached files")}>
          {others.map((file) => (
            <li key={file.id} className={cn("relative flex h-12 max-w-60 min-w-0 items-center gap-2.5 rounded-xl bg-foreground/[0.045] py-1.5 ps-1.5 ring-1 ring-inset ring-foreground/8", onRemove ? "pe-8" : "pe-3")} title={file.name}>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background/60">
                {file.image ? <ImageOffIcon className="size-4 text-muted-foreground" /> : <FileTextIcon className="size-4 text-muted-foreground" />}
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate text-xs font-medium text-foreground">{file.name}</span>
                <span className="truncate text-[11px] tabular-nums text-muted-foreground">{file.image ? t("Picture not available") : file.size !== null ? megabytes(file.size) : t("File")}</span>
              </span>
              {onRemove ? <RemoveButton name={file.name} onClick={() => onRemove(file.id)} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RemoveButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="absolute end-1 top-1 rounded-full bg-background/85 p-1 text-muted-foreground shadow-sm ring-1 ring-foreground/10 outline-none backdrop-blur transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={t("Remove {name}", { name })}
    >
      <XIcon className="size-3" />
    </button>
  );
}
