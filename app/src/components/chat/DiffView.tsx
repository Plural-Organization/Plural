// A file edit the way people read one in a code review: the file, how much changed, old and new
// line numbers, added and removed lines tinted, and the gaps between hunks marked. It opens with
// a short reveal so the change lands where the eye already is.
import { FileCodeIcon, Undo2Icon } from "lucide-react";
import { useMemo } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";

type Line = { kind: "add" | "del" | "ctx"; text: string; old: number | null; new: number | null } | { kind: "hunk"; text: string; hunk: number };

interface Parsed {
  path: string | null;
  lines: Line[];
  added: number;
  removed: number;
  /** Each hunk's own text, header line included, as `git apply` reads it. */
  hunks: string[];
}

/** Whether text is a unified diff (an edit tool's output often is). */
export function looksLikeDiff(text: string): boolean {
  return /^(---|\+\+\+) /m.test(text) && /^@@ -\d+/m.test(text);
}

export function parseDiff(text: string): Parsed {
  const lines: Line[] = [];
  let path: string | null = null;
  let oldAt = 0;
  let newAt = 0;
  let added = 0;
  let removed = 0;
  // The raw lines of each hunk, and how many old and new lines its header says are still to come,
  // so a removed line that reads "--- x" stays a removed line.
  const hunks: string[][] = [];
  let oldLeft = 0;
  let newLeft = 0;
  const raws = text.split("\n");
  if (raws.at(-1) === "") raws.pop();
  for (const raw of raws) {
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (!inHunk && raw.startsWith("+++ ")) {
      path = raw.slice(4).replace(/^b\//, "").trim() || path;
      continue;
    }
    if (!inHunk && raw.startsWith("--- ")) {
      path = path ?? (raw.slice(4).replace(/^a\//, "").trim() || null);
      continue;
    }
    const hunk = raw.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunk) {
      oldAt = Number(hunk[1]);
      newAt = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      hunks.push([raw]);
      lines.push({ kind: "hunk", text: hunk[5]?.trim() ?? "", hunk: hunks.length - 1 });
      continue;
    }
    // "\ No newline at end of file" belongs to the line before it.
    if (raw.startsWith("\\")) {
      if (hunks.length > 0 && (inHunk || hunks.at(-1)!.length > 1)) hunks.at(-1)!.push(raw);
      continue;
    }
    if (hunks.length > 0 && inHunk) hunks.at(-1)!.push(raw);
    if (raw.startsWith("+")) {
      lines.push({ kind: "add", text: raw.slice(1), old: null, new: newAt++ });
      added++;
      newLeft--;
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", text: raw.slice(1), old: oldAt++, new: null });
      removed++;
      oldLeft--;
    } else if (lines.length > 0 && !raw.startsWith("diff ") && !raw.startsWith("index ")) {
      lines.push({ kind: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, old: oldAt++, new: newAt++ });
      oldLeft--;
      newLeft--;
    }
  }
  while (lines.length > 0 && lines.at(-1)!.kind === "ctx" && (lines.at(-1) as { text: string }).text === "") lines.pop();
  return { path, lines, added, removed, hunks: hunks.map((hunk) => `${hunk.join("\n")}\n`) };
}

/** "+3 −1" with a five-block bar, like a code host's change summary. */
export function DiffStats({ added, removed, className }: { added: number; removed: number; className?: string }) {
  const total = added + removed || 1;
  const greens = Math.round((added / total) * 5);
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums", className)}>
      {added > 0 ? <span className="text-diff-addition-foreground">+{added}</span> : null}
      {removed > 0 ? <span className="text-diff-deletion-foreground">−{removed}</span> : null}
      <span className="flex gap-px" aria-hidden>
        {Array.from({ length: 5 }, (_, index) => (
          <span key={index} className={cn("size-1.5 rounded-[1px]", index < greens ? "bg-diff-addition" : index < (removed > 0 ? 5 : greens) ? "bg-diff-deletion" : "bg-foreground/15")} />
        ))}
      </span>
    </span>
  );
}

interface DiffViewProps {
  text: string;
  fallbackPath?: string;
  /** Replaces the chat's indent and height cap, for a diff shown on its own. */
  className?: string;
  bodyClassName?: string;
  /** Offers "Discard" on each hunk; it gets the hunk's raw text, as `git apply` reads it. */
  onDiscardHunk?: (hunk: string) => void;
  /** The hunk being discarded right now, by its index. */
  discarding?: number | null;
}

export function DiffView({ text, fallbackPath, className, bodyClassName, onDiscardHunk, discarding = null }: DiffViewProps) {
  const diff = useMemo(() => parseDiff(text), [text]);
  const path = diff.path ?? fallbackPath ?? "file";
  const slash = path.lastIndexOf("/");
  return (
    <div className={cn("diff-reveal overflow-hidden rounded-xl bg-code ring-1 ring-foreground/8 ring-inset", className ?? "ms-7 mt-1 mb-2")}>
      <div className="flex min-w-0 items-center gap-2 border-b border-foreground/8 px-3 py-1.5">
        <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono text-xs">
          {slash > 0 ? <span className="text-muted-foreground">{path.slice(0, slash + 1)}</span> : null}
          <span className="text-foreground">{path.slice(slash + 1)}</span>
        </span>
        <DiffStats added={diff.added} removed={diff.removed} className="ms-auto" />
      </div>
      <div className={cn("overflow-auto", bodyClassName ?? "max-h-96")}>
        <table className="w-full border-collapse font-mono text-xs leading-[1.6]">
          <tbody>
            {diff.lines.map((line, index) =>
              line.kind === "hunk" ? (
                <tr key={index} className="diff-line bg-foreground/[0.03] text-muted-foreground" style={{ animationDelay: `${Math.min(index, 40) * 10}ms` }}>
                  <td colSpan={4} className="px-3 py-0.5 text-2xs">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate">⋯ {line.text}</span>
                      {onDiscardHunk ? (
                        <button
                          type="button"
                          disabled={discarding !== null}
                          onClick={() => onDiscardHunk(diff.hunks[line.hunk]!)}
                          className="ms-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-2xs text-muted-foreground transition-colors duration-150 hover:bg-destructive/10 hover:text-destructive-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                        >
                          <Undo2Icon className={cn("size-3", discarding === line.hunk && "animate-pulse")} />
                          {t("Discard")}
                        </button>
                      ) : null}
                    </span>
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
                    <span className={cn(line.kind === "add" ? "text-diff-addition-foreground" : line.kind === "del" ? "text-diff-deletion-foreground" : "text-foreground/80")}>{line.text || " "}</span>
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
