// A file a reply names, as a link that opens it beside the chat: `src/app.ts`, `adapter.py:130`, or a
// Markdown link to a path. Only a session hosted on this computer can open its files.
import { FileCodeIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

/** Opens a file beside the chat: to read, or `edit` to change it there. `done` ends a change, and shows what is on disk. */
export type FileOpener = (path: string, line: number | null, how?: "edit" | "done") => void;

export const OpenFile = createContext<FileOpener | null>(null);

// A path with a file name that has an extension, and maybe a line: `a/b.ts`, `./b.py:12`, `/x/y.md:3-9`.
const FILE = /^(?:~?\/|\.{1,2}\/)?(?:[\p{L}\p{M}\p{N}_.@+-]+\/)*[\p{L}\p{M}\p{N}_@+-][\p{L}\p{M}\p{N}_.@+-]*\.[A-Za-z][A-Za-z0-9]{0,7}(?::(\d+)(?:[-:]\d+)?)?$/u;

// The same with spaces and brackets in its names, as files people keep have them: `~/Downloads/Отчёт за май (1).pdf`.
const SPACED = /^(?:~?\/|\.{1,2}\/)?(?:[^\s/\\:*?"<>|`$;](?:[^\n/\\:*?"<>|`$;]*[^\s/\\:*?"<>|`$;])?\/)*[^\s/\\:*?"<>|`$;][^\n/\\:*?"<>|`$;]*\.[A-Za-z][A-Za-z0-9]{0,7}(?::(\d+)(?:[-:]\d+)?)?$/u;
const DOCUMENT = /\.(?:pdf|docx?|xlsx?|pptx?|od[tsp]|rtf|epub|pages|numbers|key|png|jpe?g|gif|webp|heic|svg|mp[34]|mov|wav|m4a|csv|tsv|md|txt|html?|json|zip)$/i;

// What a bare name must end with to be a file: `product.price` and `items.length` are not.
const KNOWN = /\.(?:[cm]?[jt]sx?|d\.ts|py[iw]?|ipynb|rb|go|rs|java|kts?|swift|c|cc|cpp|cxx|h|hh|hpp|m|mm|cs|fs|vb|php|pl|lua|r|jl|dart|scala|clj|exs?|erl|hs|ml|elm|nim|zig|sol|sh|bash|zsh|fish|ps1|bat|cmd|sql|prisma|graphql|gql|proto|vue|svelte|astro|css|s[ac]ss|less|styl|html?|xml|xsl|svg|jsonc?|json5|jsonl|ya?ml|toml|ini|cfg|conf|config|env|lock|log|diff|patch|plist|gradle|properties|tf|tfvars|hcl|nix|cmake|mk|mdx?|markdown|rst|tex|txt|csv|tsv|pdf|docx?|xlsx?|pptx?|od[tsp]|rtf|epub|pages|numbers|key|png|jpe?g|gif|webp|avif|heic|ico|bmp|tiff?|psd|ai|fig|sketch|mp[34]|mov|webm|avi|mkv|wav|ogg|flac|m4a|woff2?|ttf|otf|zip|tar|t?gz|bz2|xz|7z|rar|dmg|exe|app|apk|ipa|wasm|so|dll|dylib|db|sqlite3?|pem|crt|cer|map|snap|test|spec|example|sample|local|bak|tmp|ics|vcf|eml|sum|mod|work|rules|jar|whl|gem|deb|rpm|asar|srt|vtt|glb|gltf|obj|stl)$/i;

/** A name with spaces is taken for a file only when it cannot be a command: `python main.py`, `cat notes.md`. */
function spacedRef(text: string): RegExpExecArray | null {
  const match = text.length > 1024 ? null : SPACED.exec(text);
  // An earlier word that ends like a file: `./run.sh notes.md`.
  if (match === null || /\.[A-Za-z]\w*\s/.test(text)) return null;
  if (/^(?:~?\/|\.{1,2}\/)/.test(text)) return match;
  return DOCUMENT.test(text) && (/^[^a-z]/.test(text) || /\(\d+\)\.\w+$/.test(text)) ? match : null;
}

/** The path and line a piece of text names, or null when it is not a file. */
export function fileRef(text: string): { path: string; line: number | null } | null {
  const match = FILE.exec(text.trim()) ?? spacedRef(text.trim());
  if (match === null || /^\d+(\.\d+)+$/.test(text)) return null;
  const line = match[1] === undefined ? null : Number(match[1]);
  if (line === null && !text.includes("/") && !KNOWN.test(text.trim())) return null;
  const path = line === null ? text.trim() : text.trim().slice(0, text.trim().lastIndexOf(`:${match[1]}`));
  return { path, line };
}

const CHIP = "rounded-md bg-foreground/[0.06] px-[0.4em] py-[0.12em] font-mono text-[0.85em] ring-1 ring-foreground/10 ring-inset";

export function FileLink({ path, line, children, code = false }: { path: string; line: number | null; children: ReactNode; code?: boolean }) {
  const open = use(OpenFile);
  // A session hosted elsewhere cannot open the file here: its name still reads, as plain text.
  if (open === null) return code ? <code className={`${CHIP} text-foreground/90 [box-decoration-break:clone]`}>{children}</code> : <span>{children}</span>;
  return (
    <button
      type="button"
      onClick={() => open(path, line)}
      title={line === null ? path : `${path}:${line}`}
      className={
        code
          ? `inline-flex max-w-full items-baseline gap-1 align-baseline ${CHIP} ink-link transition-[background-color,box-shadow] duration-150 hover:bg-primary/12 hover:ring-primary/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`
          : "inline-flex max-w-full items-baseline gap-1 rounded-sm align-baseline font-medium ink-link decoration-primary/40 underline-offset-[3px] transition-colors duration-150 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      }
    >
      <FileCodeIcon aria-hidden className="size-[1em] shrink-0 translate-y-[0.14em]" />
      <span className="truncate">{children}</span>
    </button>
  );
}
