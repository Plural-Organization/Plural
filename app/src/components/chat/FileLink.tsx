// A file a reply names, as a link that opens it beside the chat: `src/app.ts`, `adapter.py:130`, or a
// Markdown link to a path. Only a session hosted on this computer can open its files.
import { FileCodeIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

export const OpenFile = createContext<((path: string, line: number | null) => void) | null>(null);

// A path with a file name that has an extension, and maybe a line: `a/b.ts`, `./b.py:12`, `/x/y.md:3-9`.
const FILE = /^(?:~?\/|\.{1,2}\/)?(?:[\w.@+-]+\/)*[\w@+-][\w.@+-]*\.[A-Za-z][A-Za-z0-9]{0,7}(?::(\d+)(?:[-:]\d+)?)?$/;

/** The path and line a piece of text names, or null when it is not a file. */
export function fileRef(text: string): { path: string; line: number | null } | null {
  const match = FILE.exec(text.trim());
  if (match === null || /^\d+(\.\d+)+$/.test(text)) return null;
  const line = match[1] === undefined ? null : Number(match[1]);
  const path = line === null ? text.trim() : text.trim().slice(0, text.trim().lastIndexOf(`:${match[1]}`));
  return { path, line };
}

export function FileLink({ path, line, children, code = false }: { path: string; line: number | null; children: ReactNode; code?: boolean }) {
  const open = use(OpenFile);
  if (open === null) return null;
  return (
    <button
      type="button"
      onClick={() => open(path, line)}
      title={line === null ? path : `${path}:${line}`}
      className={
        code
          ? "inline-flex max-w-full items-baseline gap-1 rounded-[0.3em] bg-foreground/[0.07] px-[0.35em] py-[0.1em] align-baseline font-mono text-[0.86em] text-primary transition-colors hover:bg-primary/12"
          : "inline-flex max-w-full items-baseline gap-1 align-baseline text-primary underline decoration-primary/35 underline-offset-2 transition-colors hover:decoration-primary"
      }
    >
      <FileCodeIcon aria-hidden className="size-[1em] shrink-0 translate-y-[0.12em]" />
      <span className="truncate">{children}</span>
    </button>
  );
}
