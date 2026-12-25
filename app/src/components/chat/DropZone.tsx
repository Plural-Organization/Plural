// The session column takes files dropped from Finder or a screenshot dragged from the desktop;
// while something is held over it, a quiet sheet says where it goes.
import { ImagePlusIcon } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { FILE_LIMIT, PDF_LIMIT, megabytes } from "~/session/useAttachments";

interface DropZoneProps {
  enabled: boolean;
  onFiles: (files: File[]) => void;
  className?: string;
  children: ReactNode;
}

const carriesFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");

export function DropZone({ enabled, onFiles, className, children }: DropZoneProps) {
  const [over, setOver] = useState(false);
  // dragenter and dragleave fire for every child; count them to know when the pointer really left.
  const depth = useRef(0);
  return (
    <div
      className={className}
      onDragEnter={(event) => {
        if (!enabled || !carriesFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!enabled || !carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!enabled || !carriesFiles(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(event) => {
        if (!enabled || !carriesFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        const files = [...event.dataTransfer.files];
        if (files.length > 0) onFiles(files);
      }}
    >
      {children}
      <div
        aria-hidden={!over}
        className={cn(
          "pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border border-dashed border-foreground/18 bg-background/92 backdrop-blur-md transition-[opacity,visibility] duration-200",
          // Hidden, not only clear: a clear pane still keeps a blurred copy of the whole chat in graphics memory.
          over ? "visible opacity-100" : "invisible opacity-0",
        )}
      >
        <div className={cn("flex flex-col items-center gap-2 text-center transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]", over ? "translate-y-0" : "translate-y-2")}>
          <span className="flex size-11 items-center justify-center rounded-2xl bg-foreground/8 text-foreground">
            <ImagePlusIcon className="size-5" />
          </span>
          <span className="text-sm font-medium text-foreground">{t("Drop to attach")}</span>
          <span className="max-w-xs text-xs text-muted-foreground">{t("Images, PDFs up to {pdf} and text files of any kind up to {file}. Big screenshots are shrunk to fit.", { pdf: megabytes(PDF_LIMIT), file: megabytes(FILE_LIMIT) })}</span>
        </div>
      </div>
    </div>
  );
}
