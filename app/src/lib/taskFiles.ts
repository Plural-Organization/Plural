// The files of a task: how each is shown, and which of them a session gets when the task is taken (ADR 0057).
import { ATTACH_LIMITS, attachKind, attachProblem } from "@plural/client";
import { SITE_SANDBOX } from "~/lib/siteSandbox";

export const MAX_TASK_FILES = 10;

/** How a file opens in the app; "none" is only downloaded. */
export type FileView = "image" | "page" | "markdown" | "text" | "audio" | "none";

const TEXT = /\.(txt|log|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|svg|css|m?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|cs|php|sh|sql|diff|patch)$/i;

export function viewOf(name: string, mime: string): FileView {
  if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "text/html" || /\.html?$/i.test(name)) return "page";
  if (mime === "text/markdown" || /\.(md|markdown)$/i.test(name)) return "markdown";
  return mime.startsWith("text/") || mime === "application/json" || TEXT.test(name) ? "text" : "none";
}

// Nothing is fetched or sent from the page: its styles, scripts and pictures are in the file itself.
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

const HEAD = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">`;
const attribute = (text: string): string => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/**
 * A page as its frame writes it. The policy comes first, so it holds for all that follows. A page's own policy
 * does not keep it from going to another address, its parent's does: so it is in a second frame inside the first.
 */
export const frameDocument = (html: string): string =>
  `${HEAD}<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0}</style><iframe sandbox="${SITE_SANDBOX}" srcdoc="${attribute(HEAD + html)}"></iframe>`;

/** How much text all the files of a task put in front of the agent: the host cuts one file here, and ten would fill its window. */
export const TEXT_BUDGET = 256_000;

/**
 * Which files the session's agent gets, in order. The others are named, so the person knows what it did not see:
 * a kind it cannot read, a name that is a secret's, and texts past the budget.
 */
export function forAgent(files: readonly { name: string; data: Uint8Array }[]): { given: { name: string; data: Uint8Array }[]; left: string[] } {
  const given: { name: string; data: Uint8Array }[] = [];
  const left: string[] = [];
  let text = 0;
  for (const file of files) {
    const kind = attachKind(file.data);
    const size = kind === "text" ? Math.min(file.data.byteLength, TEXT_BUDGET) : 0;
    const problem = attachProblem(file.name, file.data);
    // A picture that is too big is shrunk on its way.
    const refused = problem !== null && !(problem.reason === "too_big" && problem.kind === "image");
    if (refused || text + size > TEXT_BUDGET) left.push(file.name);
    else {
      text += size;
      given.push(file);
    }
  }
  return { given, left };
}

export const IMAGE_LIMIT = ATTACH_LIMITS.image;
