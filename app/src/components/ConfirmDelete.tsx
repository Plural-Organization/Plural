// Asks before deleting something for good. With `typed`, the person types its name first, for
// what takes much with it, like a whole organization.
import { useEffect, useState } from "react";
import { Trash2Icon } from "lucide-react";
import { t } from "~/i18n";
import { reason } from "~/platform";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

interface ConfirmDeleteProps {
  open: boolean;
  title: string;
  description: string;
  action: string;
  /** The name to type before the button works. */
  typed?: string;
  /** Above an overlay that sits higher than dialogs, like the context. */
  layer?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDelete({ open, title, description, action, typed, layer, onConfirm, onClose }: ConfirmDeleteProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    if (!open) return;
    setText("");
    setProblem(null);
  }, [open]);
  const ready = typed === undefined || text.trim() === typed.trim();
  const go = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await onConfirm();
      onClose();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogPopup className="max-w-sm" layer={layer}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {typed !== undefined ? (
          <DialogPanel>
            <label className="text-xs text-muted-foreground">
              {t("Type {name} to confirm", { name: typed })}
              <Input className="mt-1.5" value={text} autoFocus onChange={(event) => setText(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && ready && !busy && void go()} />
            </label>
          </DialogPanel>
        ) : null}
        {problem !== null ? <p role="alert" className="px-6 text-xs text-destructive-foreground">{problem}</p> : null}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("Keep it")}
          </Button>
          <Button variant="destructive" disabled={busy || !ready} onClick={() => void go()}>
            {busy ? <Spinner size="sm" /> : <Trash2Icon />} {action}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
