// Asks before files go back to how they were before a message, and names them.
import { t } from "~/i18n";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

export function RestoreDialog({ files, onClose, onRestore }: { files: string[] | null; onClose: () => void; onRestore: () => void }) {
  return (
    <Dialog open={files !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Put files back?")}</DialogTitle>
          <DialogDescription>{t("They go back to how they were before this message. The conversation stays. What commands changed is not undone, and a file someone else changed since is left as it is.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto font-mono text-xs text-muted-foreground">
            {(files ?? []).map((file) => (
              <li key={file} className="break-all">
                {file}
              </li>
            ))}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button onClick={onRestore}>{t("Put files back")}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
