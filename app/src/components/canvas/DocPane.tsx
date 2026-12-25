// One document of the session beside the chat: a reply that reads as a document, a long piece of code, a file
// the agent wrote or changed, or the site built from its files. Everyone's feed makes the same list.
import { CheckIcon, CopyIcon, DownloadIcon, PencilIcon } from "lucide-react";
import { memo, use, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { cn } from "~/lib/utils";
import { t } from "~/i18n";
import { fileName, isWholePath, lineCount, type CanvasDoc } from "~/lib/canvas";
import { reason, shell } from "~/platform";
import { changeEdit, isConflict, isUnsaved, saveEdit, useFileEdit } from "~/state/fileEdits";
import { CodeLine, useHighlight } from "../chat/CodeBlock";
import { DiffView } from "../chat/DiffView";
import { OpenFile } from "../chat/FileLink";
import { Markdown } from "../chat/Markdown";
import { useSmoothText } from "../chat/smoothText";
import { SelectionLayer, type Selector } from "../chat/SelectionLayer";
import { Button } from "../ui/button";
import { EditorRoom, OpenInEditor } from "../OpenInEditor";
import { Tip } from "../ui/tip";
import { CodeEditor } from "./CodeEditor";
import { SiteDoc, type SiteDocProps } from "./SiteDoc";

export interface DocPaneProps {
  doc: CanvasDoc;
  docs: CanvasDoc[];
  onPick: (id: string) => void;
  selectors: Selector[];
  site: Omit<SiteDocProps, "entry">;
}

export function DocPane({ doc, docs, onPick, selectors, site }: DocPaneProps) {
  const room = use(EditorRoom);
  const openFile = use(OpenFile);
  // What the agent wrote or changed is that moment's text: changing it opens the file as it is now.
  const file = doc.id.startsWith("file:") ? doc.path! : null;
  const edit = useFileEdit(room, file);
  const unsaved = edit !== null && isUnsaved(edit);
  const text = edit?.text ?? doc.text;
  const save = (over = false) => room !== null && file !== null && void saveEdit(room, file, over);
  const body = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const element = body.current;
    const named = doc.line === undefined ? null : element?.querySelector(`[data-line="${doc.line}"]`);
    if (named) named.scrollIntoView({ block: "center" });
    else element?.scrollTo({ top: 0 });
    setCopied(false);
  }, [doc.id, doc.line]);

  // Follow the end while the agent is still writing. A document's text grows between its pieces too (see `LiveText`).
  const follow = useCallback(() => {
    const element = body.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);
  useEffect(() => {
    if (doc.live) follow();
  }, [doc.text, doc.live, follow]);

  const copy = () => {
    void shell().copy(doc.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([doc.text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName(doc);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b px-2.5 py-1.5">
        {docs.length > 1 ? (
          <select aria-label={t("Documents in this session")} value={doc.id} onChange={(event) => onPick(event.target.value)} className="h-7 max-w-[55%] min-w-0 truncate rounded-lg bg-foreground/[0.05] px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {docs.map((item, index) => (
              <option key={item.id} value={item.id}>
                {index + 1}. {item.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="min-w-0 truncate text-xs font-medium">{doc.title}</span>
        )}
        {room !== null && doc.path && edit === null ? <OpenInEditor room={room} file={doc.path} line={doc.line ?? null} compact /> : null}
        <span aria-live="polite" className="shrink-0 text-2xs text-muted-foreground">
          {doc.live ? t("agent is writing") : doc.kind === "site" ? t("live preview") : edit?.saving ? t("Saving…") : unsaved ? t("Not saved") : t("{count} lines", { count: String(lineCount(text)) })}
        </span>
        <span className="grow" />
        {doc.kind === "site" ? null : edit !== null ? (
          <>
            <Button size="xs" variant="ghost-muted" onClick={() => openFile?.(file!, doc.line ?? null, "done")}>
              {unsaved ? t("Discard changes") : t("Done")}
            </Button>
            <Button size="xs" disabled={!unsaved || edit.saving} onClick={() => save()}>
              {t("Save")}
            </Button>
          </>
        ) : (
          <>
            {openFile !== null && doc.path && !doc.live && (file === null || !isWholePath(file)) ? (
              <Button size="xs" variant="ghost-muted" onClick={() => openFile(doc.path!, doc.line ?? null, "edit")}>
                <PencilIcon />
                {t("Edit")}
              </Button>
            ) : null}
            <Button size="xs" variant="ghost-muted" onClick={copy}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? t("Copied") : t("Copy")}
            </Button>
            <Tip label={t("Download")}>
              <Button size="icon-xs" variant="ghost-muted" aria-label={t("Download")} onClick={download}>
                <DownloadIcon />
              </Button>
            </Tip>
          </>
        )}
      </div>
      {edit?.problem ? (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
          <span className="min-w-0 grow basis-48">{isConflict(edit) ? t("The file changed after you opened it, perhaps by the agent. Your changes are not saved.") : t(reason(edit.problem))}</span>
          {isConflict(edit) ? (
            <>
              <Button size="xs" variant="outline" onClick={() => openFile?.(file!, doc.line ?? null, "done")}>
                {t("Drop mine, show the new one")}
              </Button>
              <Button size="xs" variant="outline" onClick={() => save(true)}>
                {t("Replace it with mine")}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {doc.kind === "site" ? (
        <SiteDoc key={doc.id} entry={doc.text} {...site} />
      ) : edit !== null ? (
        <div
          ref={body}
          data-doc-body
          className="min-h-0 flex-1 overflow-auto"
          onKeyDown={(event) => {
            // By place, so that it saves in any layout.
            if (event.code !== "KeyS" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
            event.preventDefault();
            if (unsaved) save();
          }}
        >
          <CodeEditor key={doc.id} text={edit.text} name={file!} line={doc.line} onChange={(next) => changeEdit(room!, file!, next)} />
        </div>
      ) : (
        <div ref={body} data-quotable className="relative min-h-0 flex-1 overflow-auto">
          <SelectionLayer selectors={selectors} version={doc.text} />
          <div data-anchor={`canvas:${doc.id}`}>
            {doc.kind === "diff" ? (
              <DiffView text={doc.text} fallbackPath={doc.path} className="m-3" bodyClassName="" />
            ) : doc.kind === "text" ? (
              <LiveText key={doc.id} text={doc.text} live={doc.live} onGrow={follow} />
            ) : doc.id.startsWith("file:") ? (
              <CodeLines text={doc.text} name={doc.path ?? (doc.lang || null)} line={doc.line} />
            ) : (
              <LiveCode key={doc.id} text={doc.text} live={doc.live} name={doc.path ?? (doc.lang || null)} line={doc.line} onGrow={follow} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** A document, written at an even pace while the agent writes it. */
function LiveText({ text, live, onGrow }: { text: string; live: boolean; onGrow: () => void }) {
  const { shown, revealing } = useSmoothText(text, live);
  useLayoutEffect(() => {
    if (revealing) onGrow();
  }, [shown, revealing, onGrow]);
  return <Markdown text={shown} streaming={live || revealing} className="mx-auto max-w-3xl px-5 py-4" />;
}

/** Code, written at the same pace; its colours come when it is whole. */
function LiveCode({ text, live, name, line, onGrow }: { text: string; live: boolean; name: string | null; line: number | undefined; onGrow: () => void }) {
  const { shown, revealing } = useSmoothText(text, live);
  useLayoutEffect(() => {
    if (revealing) onGrow();
  }, [shown, revealing, onGrow]);
  return <CodeLines text={shown} name={live || revealing ? null : name} line={line} />;
}

/** Code in its colours with its line numbers, the line a reply named marked. */
const CodeLines = memo(function CodeLines({ text, name, line }: { text: string; name: string | null; line: number | undefined }) {
  const tokens = useHighlight(text, name);
  const lines = text.split("\n");
  return (
    <table className="my-3 border-collapse font-mono text-xs leading-relaxed">
      <tbody>
        {lines.map((content, index) => (
          <CodeRow key={index} number={index + 1} content={content} tokens={tokens?.[index]} marked={line === index + 1} />
        ))}
      </tbody>
    </table>
  );
});

// Of its own, so that code being written draws only the line that grew.
const CodeRow = memo(function CodeRow({ number, content, tokens, marked }: { number: number; content: string; tokens: ComponentProps<typeof CodeLine>["tokens"]; marked: boolean }) {
  return (
    <tr data-line={number} className={cn(marked && "bg-primary/12")}>
      <td className="w-0 ps-4 pe-4 text-right align-top text-muted-foreground/55 tabular-nums select-none">{number}</td>
      <td className="pe-4 whitespace-pre text-foreground/90">{content === "" ? " " : <CodeLine text={content} tokens={tokens} />}</td>
    </tr>
  );
});
