// A file edit the way people read one in a code review: the file, how much changed, old and new
// line numbers, added and removed lines tinted, and the gaps between hunks marked. It opens with
// a short reveal so the change lands where the eye already is.
import { FileCodeIcon } from "lucide-react";
import { useMemo } from "react";
import { parseDiff } from "~/lib/diff";
import { cn } from "~/lib/utils";
import { CodeLine, CopyButton, useHighlight } from "./CodeBlock";

/** "+3 −1" with a five-block bar, like a code host's change summary. */
export function DiffStats({ added, removed, bar = true, className }: { added: number; removed: number; /** The five squares, for a row with room for them. */ bar?: boolean; className?: string }) {
  const total = added + removed || 1;
  const greens = Math.round((added / total) * 5);
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums", className)}>
      {added > 0 ? <span className="text-diff-addition-foreground">+{added}</span> : null}
      {removed > 0 ? <span className="text-diff-deletion-foreground">−{removed}</span> : null}
      {bar ? <span className="flex gap-px" aria-hidden>
        {Array.from({ length: 5 }, (_, index) => (
          <span key={index} className={cn("size-1.5 rounded-[1px]", index < greens ? "bg-diff-addition" : index < (removed > 0 ? 5 : greens) ? "bg-diff-deletion" : "bg-foreground/15")} />
        ))}
      </span> : null}
    </span>
  );
}

interface DiffViewProps {
  text: string;
  fallbackPath?: string;
  /** Replaces the chat's indent and height cap, for a diff shown on its own. */
  className?: string;
  bodyClassName?: string;
}

export function DiffView({ text, fallbackPath, className, bodyClassName }: DiffViewProps) {
  const diff = useMemo(() => parseDiff(text), [text]);
  const path = diff.path ?? fallbackPath ?? "file";
  const slash = path.lastIndexOf("/");
  // shortcut: old and new lines are coloured as one text, so a string or comment that a hunk opens
  // or closes can tint a line or two wrongly; ChangesPane colours each side apart, do that if it shows.
  // A hunk's header stands as an empty line, so the colours line up with the rows.
  const code = useMemo(() => diff.lines.map((line) => (line.kind === "hunk" ? "" : line.text)).join("\n"), [diff]);
  const tokens = useHighlight(code, path);
  return (
    <div className={cn("group/code diff-reveal overflow-hidden rounded-xl bg-code ring-1 ring-foreground/8 ring-inset", className ?? "ms-7 mt-1 mb-2")}>
      <div className="flex min-w-0 items-center gap-2 border-b border-foreground/8 px-3 py-1.5">
        <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono text-xs">
          {slash > 0 ? <span className="text-muted-foreground">{path.slice(0, slash + 1)}</span> : null}
          <span className="text-foreground">{path.slice(slash + 1)}</span>
        </span>
        <DiffStats added={diff.added} removed={diff.removed} className="ms-auto" />
        <CopyButton text={text} className="-me-1.5 opacity-70 group-hover/code:opacity-100 focus-visible:opacity-100" />
      </div>
      <div className={cn("overflow-auto", bodyClassName ?? "max-h-96")}>
        <table className="w-full border-collapse font-mono text-xs leading-[1.6]">
          <tbody>
            {diff.lines.map((line, index) =>
              line.kind === "hunk" ? (
                <tr key={index} className="diff-line bg-foreground/[0.03] text-muted-foreground" style={{ animationDelay: `${Math.min(index, 40) * 10}ms` }}>
                  <td colSpan={4} className="px-3 py-0.5 text-2xs">
                    <span className="block min-w-0 truncate">⋯ {line.text}</span>
                  </td>
                </tr>
              ) : (
                <tr
                  key={index}
                  className={cn("diff-line", line.kind === "add" && "bg-diff-addition/10", line.kind === "del" && "bg-diff-deletion/10")}
                  style={{ animationDelay: `${Math.min(index, 40) * 10}ms` }}
                >
                  <td className={cn("w-1 p-0", line.kind === "add" && "bg-diff-addition", line.kind === "del" && "bg-diff-deletion")} />
                  <td className="w-10 px-2 text-end text-muted-foreground select-none">{line.old ?? ""}</td>
                  <td className="w-10 px-2 text-end text-muted-foreground select-none">{line.new ?? ""}</td>
                  <td className="pe-3 whitespace-pre">
                    <span className={cn("me-2 inline-block w-2 select-none", line.kind === "add" ? "text-diff-addition-foreground" : line.kind === "del" ? "text-diff-deletion-foreground" : "text-transparent")}>
                      {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                    </span>
                    <span className={cn(tokens === null ? (line.kind === "add" ? "text-diff-addition-foreground" : line.kind === "del" ? "text-diff-deletion-foreground" : "text-foreground/80") : "text-foreground/90")}>
                      {line.text === "" ? " " : <CodeLine text={line.text} tokens={tokens?.[index]} />}
                    </span>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
