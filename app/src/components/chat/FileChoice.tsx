// A reply named a file by a name several files of the session's folder have (`go.mod` in a folder of
// projects): the person says which one they meant, the last changed first.
import { FileCodeIcon } from "lucide-react";
import { t } from "~/i18n";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

export interface SeveralFiles {
  asked: string;
  line: number | null;
  matches: string[];
  /** It was asked for to be changed. */
  edit: boolean;
}

export function FileChoice({ files, onPick, onClose }: { files: SeveralFiles | null; onPick: (path: string, files: SeveralFiles) => void; onClose: () => void }) {
  return (
    <Dialog open={files !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        {files !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("Which {name}?", { name: files.asked })}</DialogTitle>
              <DialogDescription>{t("Several files in this folder have that name. The last changed is first.")}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="-mx-2 flex max-h-[min(24rem,50dvh)] flex-col gap-0.5 overflow-y-auto">
                {files.matches.map((path) => {
                  const cut = path.lastIndexOf("/") + 1;
                  return (
                    <button
                      key={path}
                      type="button"
                      title={path}
                      onClick={() => onPick(path, files)}
                      className="flex shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-start font-mono text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <FileCodeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 break-all">
                        {path.slice(0, cut)}
                        <span className="text-muted-foreground">{path.slice(cut)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </DialogPanel>
          </>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
