import { memo, use, type ReactNode } from "react";
import { t } from "~/i18n";
import { CODE_LINES, lineCount } from "~/lib/canvas";
import { blocks } from "~/lib/markdown";
import { cn } from "~/lib/utils";
import { DocCard, OpenDoc } from "./DocCard";

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*|(?<![\w])_[^_\s][^_\n]*_(?![\w]))|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))|(@[\w.-]+)/g;

function inline(text: string, depth = 0): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  // Bold and italic text can hold code, links and mentions of their own: read them once more.
  const inner = (body: string) => (depth < 2 ? inline(body, depth + 1) : body);
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(text.slice(last, at));
    const token = match[0];
    if (match[1]) {
      nodes.push(
        <code key={key++} className="rounded-[0.3em] bg-foreground/[0.07] px-[0.35em] py-[0.1em] font-mono text-[0.86em] text-foreground/90 [box-decoration-break:clone]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      nodes.push(<strong key={key++} className="font-semibold text-foreground">{inner(token.slice(2, -2))}</strong>);
    } else if (match[3]) {
      nodes.push(<em key={key++}>{inner(token.slice(1, -1))}</em>);
    } else if (match[4]) {
      const split = token.indexOf("](");
      nodes.push(
        <a key={key++} href={token.slice(split + 2, -1)} target="_blank" rel="noopener noreferrer" className="text-primary underline decoration-primary/35 underline-offset-2 transition-colors hover:decoration-primary">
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

/** Parsing is the costly part, so a message redraws only when its text or streaming changes.
 * With `docId`, a long code block stands as a card that opens it in the canvas. */
export const Markdown = memo(function Markdown({ text, streaming = false, className, docId }: { text: string; streaming?: boolean; className?: string; docId?: string }) {
  const openDoc = use(OpenDoc);
  let code = -1;
  return (
    <div className={cn("chat-markdown min-w-0 space-y-3 text-sm leading-relaxed text-foreground/92 wrap-break-word", className)}>
      {blocks(text).map((block, index) => {
        switch (block.kind) {
          case "code": {
            code += 1;
            const lines = lineCount(block.text);
            if (docId !== undefined && openDoc !== null && lines >= CODE_LINES) {
              const id = `${docId}:${code}`;
              return <DocCard key={index} title={block.lang || "code"} meta={t("{count} lines", { count: String(lines) })} preview={block.text} onOpen={() => openDoc(id)} />;
            }
            return (
              <div key={index} className="min-w-0 overflow-hidden rounded-lg bg-code ring-1 ring-foreground/8 ring-inset" data-lang={block.lang || undefined}>
                {block.lang ? (
                  <div className="border-b border-foreground/6 px-3.5 py-1 font-mono text-2xs text-muted-foreground select-none">{block.lang}</div>
                ) : null}
                <pre className="overflow-x-auto px-3.5 py-3 font-mono text-xs leading-relaxed text-foreground/90">
                  <code>{block.text}</code>
                </pre>
              </div>
            );
          }
          case "heading": {
            const size = ["text-base tracking-tight", "text-[15px] tracking-tight", "text-sm", "text-sm text-foreground/80"][block.level - 1] ?? "text-sm";
            return (
              <p key={index} role="heading" aria-level={block.level} className={cn("pt-1.5 leading-snug font-semibold text-foreground text-pretty first:pt-0", size)}>
                {inline(block.text)}
              </p>
            );
          }
          case "list": {
            const Tag = block.ordered ? "ol" : "ul";
            return (
              <Tag key={index} className={cn("space-y-1.5 ps-5 marker:text-muted-foreground", block.ordered ? "list-decimal marker:tabular-nums" : "list-disc")}>
                {block.items.map((item, position) => (
                  <li key={position}>{inline(item)}</li>
                ))}
              </Tag>
            );
          }
          case "table":
            return (
              <div key={index} className="min-w-0 overflow-x-auto rounded-lg ring-1 ring-foreground/8 ring-inset">
                <table className="w-full border-collapse text-[13px]">
                  <thead>
                    <tr>
                      {block.headers.map((cell, column) => (
                        <th key={column} className="border-b border-foreground/10 bg-foreground/[0.04] px-3 py-1.5 text-left font-semibold">
                          {inline(cell)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, position) => (
                      <tr key={position} className="border-t border-foreground/6">
                        {row.map((cell, column) => (
                          <td key={column} className="px-3 py-1.5 align-top">
                            {inline(cell)}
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
              <blockquote key={index} className="border-s-2 border-foreground/15 ps-3 text-muted-foreground">
                {inline(block.text)}
              </blockquote>
            );
          case "paragraph":
            return (
              <p key={index} className="whitespace-pre-wrap">
                {inline(block.text)}
              </p>
            );
        }
      })}
      {streaming ? <span aria-hidden className="inline-block h-4 w-1.5 translate-y-0.5 rounded-sm bg-foreground/60 motion-safe:animate-pulse" /> : null}
    </div>
  );
});
