// Editing a prompt already sent, in place of its bubble, as on Claude.ai: the same text and files
// (files can be dropped), Cancel and Send. Sending makes a new version of the conversation from
// this prompt on; the original stays as it was.
import { AlertCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { isMacPlatform } from "~/lib/utils";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Spinner } from "../ui/spinner";
import { MessageFiles, type FileRef } from "./MessageFiles";

export interface EditDraft {
  text: string;
  files: string[];
}

export function PromptEditor({
  initial,
  files,
  running,
  busy,
  error,
  onCancel,
  onSend,
  onFetch,
}: {
  initial: EditDraft;
  files: FileRef[];
  /** The agent is working: sending stops that run first. */
  running: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSend: (draft: EditDraft) => void;
  onFetch: (id: string) => void;
}) {
  const [text, setText] = useState(initial.text);
  const [kept, setKept] = useState(initial.files);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const element = area.current;
    if (element === null) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  const empty = text.trim() === "" && kept.length === 0;
  const changed = text !== initial.text || kept.length !== initial.files.length;
  const send = () => {
    if (!empty && !busy) onSend({ text: text.trim(), files: kept });
  };
  const shown = files.filter((file) => kept.includes(file.id));
  return (
    <div
      className="flex w-full max-w-[min(100%,40rem)] flex-col gap-2 rounded-2xl bg-message p-2 ring-1 ring-inset ring-foreground/12 animate-step-in"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          send();
        }
      }}
    >
      {shown.length > 0 ? <MessageFiles files={shown} mine={false} compact className="ms-0 max-w-full px-1.5 pt-1.5" onFetch={onFetch} onRemove={busy ? undefined : (id) => setKept((current) => current.filter((item) => item !== id))} /> : null}
      <textarea
        ref={area}
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={busy}
        rows={1}
        aria-label={t("Edit your message")}
        className="max-h-72 min-h-10 w-full resize-none bg-transparent px-2 py-1.5 text-sm leading-relaxed text-message-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:opacity-70"
      />
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 px-2 text-xs text-destructive-foreground">
          <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 wrap-break-word">{error}</span>
        </p>
      ) : running ? (
        <p className="px-2 text-xs text-muted-foreground">{t("The agent is still working. Sending stops this run first.")}</p>
      ) : null}
      <div className="flex items-center justify-end gap-1.5">
        <span className="me-auto hidden ps-2 text-2xs text-muted-foreground @md/chat:inline">
          {running || error ? null : t("A new version starts from here; the original stays.")}
        </span>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          {t("Cancel")}
        </Button>
        <Button size="sm" onClick={send} disabled={empty || busy || (!changed && error === null)}>
          {busy ? <Spinner size="xs" /> : null}
          {error ? t("Try again") : running ? t("Stop and send") : t("Send")}
          {!busy ? <Kbd className="h-4 min-w-4 bg-white/15 px-1 font-mono text-3xs text-current">{isMacPlatform() ? "⌘↵" : "Ctrl↵"}</Kbd> : null}
        </Button>
      </div>
    </div>
  );
}
