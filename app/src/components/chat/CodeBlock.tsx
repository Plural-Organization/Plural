// Code as people read it in an editor: its language or file on top, a copy button, colours for its
// tokens in the app's light and dark theme, and long lines that scroll rather than wrap.
import { CheckIcon, CopyIcon, FileCodeIcon } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import type { Token } from "~/lib/diff";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { Button } from "../ui/button";
import { Tip } from "../ui/tip";

/** Past this the colours cost more than they are worth: the text shows plain. */
export const MAX_COLORED = 60_000;

/** Each line's colours, worked out off the first paint; null until they are, or when the language is unknown. */
export function useHighlight(code: string, name: string | null, enabled = true): Token[][] | null {
  const [found, setFound] = useState<{ of: string; tokens: Token[][] } | null>(null);
  useEffect(() => {
    if (!enabled || name === null || code.length > MAX_COLORED) return;
    let stale = false;
    // highlight.js is loaded on its own, the first time some code needs it.
    void import("~/lib/highlight").then(({ highlight, languageOf }) => {
      const language = languageOf(name);
      if (stale || language === null) return;
      setFound({ of: `${name}\u0000${code}`, tokens: highlight(code.split("\n"), language) });
    });
    return () => {
      stale = true;
    };
  }, [code, name, enabled]);
  return found !== null && found.of === `${name}\u0000${code}` ? found.tokens : null;
}

/** One line in its colours; without them, the plain text. */
export function CodeLine({ text, tokens }: { text: string; tokens: Token[] | undefined }) {
  if (tokens === undefined || tokens.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  tokens.forEach((token, index) => {
    const piece = text.slice(at, at + token.length);
    at += token.length;
    parts.push(token.color === null ? piece : <span key={index} data-code={token.color}>{piece}</span>);
  });
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Tip label={copied ? t("Copied") : t("Copy")} side="top">
      <Button
        size="icon-xs"
        variant="ghost-muted"
        className={cn("shrink-0", copied && "text-success-foreground", className)}
        aria-label={copied ? t("Copied") : t("Copy")}
        onClick={() => void shell().copy(text).then(() => setCopied(true), () => undefined)}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </Tip>
  );
}

interface CodeBlockProps {
  code: string;
  /** The fence's language, when it named one. */
  lang?: string;
  /** The file the code is from, when known: shown in place of the language, and read for its colours. */
  file?: string;
  /** Still being written: coloured once it is done, so a reply streaming in stays cheap. */
  streaming?: boolean;
  className?: string;
}

// Memoised: a streaming reply redraws its markdown per token, and the blocks already written stay as they are.
export const CodeBlock = memo(function CodeBlock({ code, lang = "", file, streaming = false, className }: CodeBlockProps) {
  const tokens = useHighlight(code, file ?? (lang || null), !streaming);
  const lines = code.split("\n");
  const slash = file === undefined ? -1 : file.lastIndexOf("/");
  return (
    <div className={cn("group/code min-w-0 overflow-hidden rounded-xl bg-code ring-1 ring-foreground/8 ring-inset", className)} data-lang={lang || undefined}>
      <div className="flex h-8 min-w-0 items-center gap-2 border-b border-foreground/6 ps-3.5 pe-1 font-mono text-2xs text-muted-foreground select-none">
        {file !== undefined ? (
          <span className="flex min-w-0 items-center gap-1.5" title={file}>
            <FileCodeIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">
              {slash > 0 ? <span>{file.slice(0, slash + 1)}</span> : null}
              <span className="text-foreground/85">{file.slice(slash + 1)}</span>
            </span>
          </span>
        ) : (
          <span className="truncate">{lang || t("code")}</span>
        )}
        <CopyButton text={code} className="ms-auto opacity-70 group-hover/code:opacity-100 focus-visible:opacity-100" />
      </div>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-[13px] leading-relaxed text-foreground/90 [tab-size:4]">
        <code>
          {lines.map((line, index) => (
            <span key={index} className="block min-h-[1lh]">
              <CodeLine text={line} tokens={tokens?.[index]} />
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
});
