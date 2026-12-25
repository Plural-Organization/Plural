// What is in a file somebody sent, shown inside the app: a picture, a page, Markdown or plain text. It comes from other
// people and their agents, so a page among them runs in a frame with no way into the app.
import type { Attachment } from "@plural/client";
import { FileCodeIcon, FileIcon, FileTextIcon, ImageIcon, MicIcon } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref } from "react";
import { t } from "~/i18n";
import { SITE_SANDBOX } from "~/lib/siteSandbox";
import { frameDocument, viewOf, type FileView } from "~/lib/taskFiles";
import { attachmentBytes, useAttachment } from "~/state/attachments";
import { Markdown } from "../../chat/Markdown";
import { Spinner } from "../../ui/spinner";

export const ICONS: Record<FileView, typeof FileIcon> = { image: ImageIcon, page: FileCodeIcon, markdown: FileTextIcon, text: FileTextIcon, audio: MicIcon, none: FileIcon };

export function Thumbnail({ id }: { id: string }) {
  const { url } = useAttachment(id);
  return url === null ? <ImageIcon className="size-4 text-muted-foreground" /> : <img src={url} alt="" className="size-full object-cover" />;
}

const SHOWN_CHARS = 200_000;

/** A page somebody's agent made. Its scripts run, apart from the app and with the network closed to them. */
function Page({ name, html }: { name: string; html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      if ((event.data as { from?: unknown } | null)?.from === "plural-frame-ready") frame.current.contentWindow?.postMessage({ from: "plural-frame-page", html: frameDocument(html) }, "*");
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [html]);
  return <iframe ref={frame} title={name} sandbox={SITE_SANDBOX} src="./assets/canvas-frame.html" className="size-full border-0 bg-white" />;
}

/** `overlay` is drawn over a picture, `onPoint` is told where in it (0 to 1) it was pressed. */
export function FileBody({ file, ref, overlay, onPoint }: { file: Attachment; ref?: Ref<HTMLDivElement>; overlay?: ReactNode; onPoint?: ((point: { x: number; y: number }) => void) | undefined }) {
  const view = viewOf(file.name, file.mime);
  const [read, setRead] = useState<{ id: string; text: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const picture = file.kind === "image";
  useEffect(() => {
    if (picture || view === "audio" || view === "none") return;
    let alive = true;
    void attachmentBytes(file.id).then(
      (bytes) => alive && setRead({ id: file.id, text: new TextDecoder().decode(bytes) }),
      () => alive && setFailed(file.id),
    );
    return () => {
      alive = false;
    };
  }, [file.id, picture, view]);
  const text = read?.id === file.id ? read.text : null;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto">
        {failed === file.id ? <p role="alert" className="p-6 text-sm text-muted-foreground">{t("Could not load")}</p>
        : picture ? <Picture id={file.id} name={file.name} overlay={overlay} onPoint={onPoint} />
        : view === "audio" ? <Sound id={file.id} />
        : view === "none" ? <p className="p-6 text-sm text-muted-foreground">{t("Plural cannot show this file. Download it to open it on your computer.")}</p>
        : text === null ? <Spinner className="m-6" />
        : view === "page" ? <Page key={file.id} name={file.name} html={text} />
        : <div ref={ref}>
            {view === "markdown" ? <Markdown text={text.slice(0, SHOWN_CHARS)} className="mx-auto max-w-3xl px-6 py-5" />
            : <pre className="p-4 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">{text.slice(0, SHOWN_CHARS)}</pre>}
          </div>}
        {text !== null && view !== "page" && text.length > SHOWN_CHARS ? <p className="px-6 pb-5 text-xs text-muted-foreground">{t("Only the start is shown. Download the file for the rest.")}</p> : null}
      </div>
      {view === "page" ? <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t("This page runs apart from Plural and cannot reach your data.")}</p> : null}
    </>
  );
}

function Picture({ id, name, overlay, onPoint }: { id: string; name: string; overlay?: ReactNode; onPoint?: ((point: { x: number; y: number }) => void) | undefined }) {
  const { url, error } = useAttachment(id);
  if (error) return <p role="alert" className="p-6 text-sm text-muted-foreground">{t("Could not load")}</p>;
  if (url === null) return <Spinner className="m-6" />;
  const point = (event: ReactMouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onPoint?.({ x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) });
  };
  return (
    <div className="flex h-full items-center justify-center p-4">
      <div className="relative max-h-full w-fit" onClick={onPoint === undefined ? undefined : point}>
        <img src={url} alt={name} className={onPoint === undefined ? "max-h-[75vh]" : "max-h-[75vh] cursor-crosshair"} />
        {overlay}
      </div>
    </div>
  );
}

function Sound({ id }: { id: string }) {
  const { url } = useAttachment(id);
  return url === null ? <Spinner className="m-6" /> : <audio controls src={url} className="m-6" />;
}
