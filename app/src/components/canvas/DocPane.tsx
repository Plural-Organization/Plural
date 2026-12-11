// One document of the session beside the chat: a reply that reads as a document, a long piece of code, a file
// the agent wrote or changed, or the site built from its files. Everyone's feed makes the same list.
import { CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { memo, use, useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { t } from "~/i18n";
import { fileName, lineCount, type CanvasDoc } from "~/lib/canvas";
import { shell } from "~/platform";
import { DiffView } from "../chat/DiffView";
import { Markdown } from "../chat/Markdown";
import { SelectionLayer, type Selector } from "../chat/SelectionLayer";
import { Button } from "../ui/button";
import { EditorFolder, OpenInEditor } from "../OpenInEditor";
import { Tip } from "../ui/tip";
import { SiteDoc, type SiteDocProps } from "./SiteDoc";

export interface DocPaneProps {
  doc: CanvasDoc;
  docs: CanvasDoc[];
  onPick: (id: string) => void;
  selectors: Selector[];
  site: Omit<SiteDocProps, "entry">;
}

export function DocPane({ doc, docs, onPick, selectors, site }: DocPaneProps) {
  const folder = use(EditorFolder);
  const body = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const element = body.current;
    const named = doc.line === undefined ? null : element?.querySelector(`[data-line="${doc.line}"]`);
    if (named) named.scrollIntoView({ block: "center" });
    else element?.scrollTo({ top: 0 });
    setCopied(false);
  }, [doc.id, doc.line]);

  // Follow the end while the agent is still writing.
  useEffect(() => {
    const element = body.current;
    if (element && doc.live) element.scrollTop = element.scrollHeight;
  }, [doc.text, doc.live]);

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
        {folder !== null && doc.path ? <OpenInEditor folder={folder} file={doc.path} line={doc.line ?? null} compact /> : null}
        <span aria-live="polite" className="shrink-0 text-2xs text-muted-foreground">
          {doc.live ? <span className="live-tool-shine">{t("agent is writing")}</span> : doc.kind === "site" ? t("live preview") : t("{count} lines", { count: String(lineCount(doc.text)) })}
        </span>
        <span className="grow" />
        {doc.kind === "site" ? null : (
          <>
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
      {doc.kind === "site" ? (
        <SiteDoc key={doc.id} entry={doc.text} {...site} />
      ) : (
        <div ref={body} data-quotable className="relative min-h-0 flex-1 overflow-auto">
          <SelectionLayer selectors={selectors} version={doc.text} />
          <div data-anchor={`canvas:${doc.id}`}>
            {doc.kind === "diff" ? (
              <DiffView text={doc.text} fallbackPath={doc.path} className="m-3" bodyClassName="" />
            ) : doc.kind === "text" ? (
              <Markdown text={doc.text} streaming={doc.live} className="mx-auto max-w-3xl px-5 py-4" />
            ) : (
              <CodeLines text={doc.text} line={doc.line} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Code with its line numbers, the line a reply named marked. */
const CodeLines = memo(function CodeLines({ text, line }: { text: string; line: number | undefined }) {
  const lines = text.split("\n");
  return (
    <table className="my-3 border-collapse font-mono text-xs leading-relaxed">
      <tbody>
        {lines.map((content, index) => (
          <tr key={index} data-line={index + 1} className={cn(line === index + 1 && "bg-primary/12")}>
            <td className="w-0 ps-4 pe-4 text-right align-top text-muted-foreground/55 tabular-nums select-none">{index + 1}</td>
            <td className="pe-4 whitespace-pre text-foreground/90">{content || " "}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
});
