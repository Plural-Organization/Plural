import { memo, use, type ReactNode } from "react";
import { t } from "~/i18n";
import { CODE_LINES, lineCount } from "~/lib/canvas";
import { blocks, sameBlock, whileWriting, type Block } from "~/lib/markdown";
import { cn } from "~/lib/utils";
import { CodeBlock } from "./CodeBlock";
import { DocCard, OpenDoc } from "./DocCard";
import { FileLink, OpenFile, fileRef } from "./FileLink";

// An item of a list of tasks: `[x] done`, `[ ] open`.
const TASK = /^\[([ xX])\]\s+(.*)$/s;

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*|(?<![\w])_[^_\s][^_\n]*_(?![\w]))|(\[[^[\]\n]+\]\((?:<[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+|(?:~?\/|\.{1,2}\/|file:\/\/)(?:[^()\n]|\([^()\n]*\))+|[^)\s]+)\))|(@[\w.-]+)/g;

function decoded(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

function inlineNodes(text: string, depth = 0, files = false): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  // Bold and italic text can hold code, links and mentions of their own: read them once more.
  const inner = (body: string) => (depth < 2 ? inlineNodes(body, depth + 1, files) : body);
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(text.slice(last, at));
    const token = match[0];
    const ref = files && match[1] ? fileRef(token.slice(1, -1)) : null;
    if (ref !== null) {
      nodes.push(
        <FileLink key={key++} path={ref.path} line={ref.line} code>
          {token.slice(1, -1)}
        </FileLink>,
      );
    } else if (match[1]) {
      nodes.push(
        <code key={key++} className="rounded-md bg-foreground/[0.06] px-[0.4em] py-[0.12em] font-mono text-[0.85em] text-foreground/90 ring-1 ring-foreground/10 ring-inset [box-decoration-break:clone]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      nodes.push(<strong key={key++} className="font-semibold text-foreground">{inner(token.slice(2, -2))}</strong>);
    } else if (match[3]) {
      nodes.push(<em key={key++}>{inner(token.slice(1, -1))}</em>);
    } else if (match[4]) {
      const split = token.indexOf("](");
      const target = token.slice(split + 2, -1).replace(/^<(.*)>$/, "$1");
      if (!/^https?:\/\//.test(target)) {
        const local = files ? fileRef(decoded(target.replace(/^file:\/\//, "").replace(/#L(\d+)(?:-L?\d+)?$/, ":$1"))) : null;
        nodes.push(
          local === null ? (
            <span key={key++}>{inner(token.slice(1, split))}</span>
          ) : (
            <FileLink key={key++} path={local.path} line={local.line}>
              {token.slice(1, split).replace(/^`(.*)`$/, "$1")}
            </FileLink>
          ),
        );
        last = at + token.length;
        continue;
      }
      nodes.push(
        <a key={key++} href={target} target="_blank" rel="noopener noreferrer" className="text-primary underline decoration-primary/35 underline-offset-2 transition-colors hover:decoration-primary">
          {token.slice(1, split)}
        </a>,
      );
    } else {
      nodes.push(<span key={key++} className="font-medium text-primary">{token}</span>);
    }
    last = at + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** One line of text with its marks. Memoised, so a list or a table being written draws only the item that grew. */
const Inline = memo(function Inline({ text, files }: { text: string; files: boolean }) {
  return <>{inlineNodes(text, 0, files)}</>;
});

interface BlockViewProps {
  block: Block;
  /** This code block's place among the message's own, which names it in the canvas. */
  code: number;
  docId?: string;
  /** The last block of a message still being written. */
  writing: boolean;
}

// A reply being written is read anew for each frame, and all of its blocks but the last say what they said before.
const BlockView = memo(function BlockView({ block, code, docId, writing }: BlockViewProps) {
  const openDoc = use(OpenDoc);
  const files = use(OpenFile) !== null;
  switch (block.kind) {
    case "code": {
      const lines = lineCount(block.text);
      if (docId !== undefined && openDoc !== null && lines >= CODE_LINES) {
        const id = `${docId}:${code}`;
        return <DocCard title={block.file ?? (block.lang || "code")} meta={t("{count} lines", { count: String(lines) })} preview={block.text} writing={writing} onOpen={() => openDoc(id)} />;
      }
      return <CodeBlock code={block.text} lang={block.lang} {...(block.file ? { file: block.file } : {})} streaming={writing} />;
    }
    case "heading": {
      // A heading opens a part of the answer: air above it, so the eye finds the parts before the words.
      const size = ["pt-6 text-2xl font-bold tracking-tight", "pt-5 text-xl font-bold tracking-tight", "pt-3 text-[17px] font-semibold", "pt-2 text-[15px] font-semibold text-foreground/85"][block.level - 1] ?? "text-[15px] font-semibold";
      return (
        <p role="heading" aria-level={block.level} className={cn("font-display leading-snug text-foreground text-pretty first:pt-0", size)}>
          <Inline text={block.text} files={files} />
        </p>
      );
    }
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag start={block.start} className={cn("space-y-2 ps-5 marker:text-muted-foreground", block.ordered ? "list-decimal marker:tabular-nums" : "list-disc")}>
          {block.items.map((item, position) => {
            const task = TASK.exec(item);
            if (task === null) return <li key={position}><Inline text={item} files={files} /></li>;
            return (
              <li key={position} className="-ms-5 flex list-none items-baseline gap-2">
                <input type="checkbox" checked={task[1] !== " "} disabled readOnly className="size-3.5 shrink-0 translate-y-0.5 accent-primary" />
                <span className="min-w-0"><Inline text={task[2]!} files={files} /></span>
              </li>
            );
          })}
        </Tag>
      );
    }
    case "table":
      return (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {block.headers.map((cell, column) => (
                  <th key={column} className="border-b border-foreground/12 py-2.5 pe-5 text-left font-medium text-muted-foreground last:pe-0">
                    <Inline text={cell} files={files} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, position) => (
                <tr key={position} className="border-b border-foreground/6 last:border-b-0">
                  {row.map((cell, column) => (
                    <td key={column} className="py-2.5 pe-5 align-top last:pe-0">
                      <Inline text={cell} files={files} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "quote":
      return (
        <blockquote className="border-s-2 border-foreground/15 ps-4 text-muted-foreground">
          <Inline text={block.text} files={files} />
        </blockquote>
      );
    case "paragraph":
      return (
        <p className="whitespace-pre-wrap">
          <Inline text={block.text} files={files} />
        </p>
      );
  }
}, (a, b) => a.code === b.code && a.docId === b.docId && a.writing === b.writing && sameBlock(a.block, b.block));

/** Parsing is the costly part, so a message redraws only when its text or streaming changes.
 * With `docId`, a long code block stands as a card that opens it in the canvas. */
export const Markdown = memo(function Markdown({ text, streaming = false, className, docId }: { text: string; streaming?: boolean; className?: string; docId?: string }) {
  let code = -1;
  const parsed = blocks(streaming ? whileWriting(text) : text);
  return (
    <div data-streaming={streaming ? "" : undefined} className={cn("chat-markdown min-w-0 space-y-4 text-[15px] leading-[1.7] text-foreground/92 wrap-break-word", className)}>
      {parsed.map((block, index) => {
        if (block.kind === "code") code += 1;
        return <BlockView key={index} block={block} code={block.kind === "code" ? code : -1} docId={docId} writing={streaming && index === parsed.length - 1} />;
      })}
    </div>
  );
});
