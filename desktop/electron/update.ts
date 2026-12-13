// Updating the app without an Apple Developer ID. The built-in updater (Squirrel.Mac) needs a signed app, so this one
// takes the release's zip itself: a file the app downloads has no quarantine mark, which is what Gatekeeper reacts to.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";

export const RELEASES_API = "https://api.github.com/repos/Plural-Organization/Plural/releases/latest";
const ASSETS = "https://github.com/Plural-Organization/Plural/releases/download/";
const MAX_BYTES = 1024 * 1024 * 1024;

export interface UpdateInfo {
  version: string;
  zipUrl: string;
  /** Null for a release that published no checksum: it can be announced, not installed. */
  sumUrl: string | null;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Whether `latest` is a newer release than `current`, by the first three numbers. Not the client's `hostAtLeast`: the tests run this file by itself, without the client's bundler. */
export function isNewer(latest: string, current: string): boolean {
  const numbers = (text: string) => text.split(".").slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [numbers(latest), numbers(current)];
  for (let index = 0; index < 3; index++) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) > (b[index] ?? 0);
  return false;
}

/** The newest release if it is newer than this app and carries a build for this chip; null when there is nothing to do. */
export async function checkForUpdate(current: string, arch: string, fetcher: Fetcher = fetch): Promise<UpdateInfo | null> {
  const answer = await fetcher(RELEASES_API, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
  const release = (await answer.json()) as { tag_name?: string; assets?: { name?: string; browser_download_url?: string }[] };
  const version = (release.tag_name ?? "").replace(/^v/, "");
  if (version === "" || !isNewer(version, current)) return null;
  const urlOf = (name: string): string | null => {
    const found = release.assets?.find((asset) => asset.name === name)?.browser_download_url;
    return typeof found === "string" && found.startsWith(ASSETS) ? found : null;
  };
  const zipUrl = urlOf(`Plural-Code-${arch}.zip`);
  return zipUrl === null ? null : { version, zipUrl, sumUrl: urlOf(`Plural-Code-${arch}.zip.sha256`) };
}

/** Downloads the release's zip to `file` and checks it against its published sha256; the file is only good when this returns. */
export async function downloadUpdate(info: UpdateInfo, file: string, onProgress: (fraction: number) => void, fetcher: Fetcher = fetch): Promise<void> {
  if (info.sumUrl === null) throw new Error(`Plural ${info.version} has no checksum yet, so the app cannot check the download. Install it from the website.`);
  const sums = await fetcher(info.sumUrl, { signal: AbortSignal.timeout(15_000) });
  const wanted = /^[0-9a-f]{64}/i.exec(sums.ok ? await sums.text() : "")?.[0]?.toLowerCase();
  if (wanted === undefined) throw new Error("The checksum of the update could not be read.");
  const answer = await fetcher(info.zipUrl);
  if (!answer.ok || answer.body === null) throw new Error(`The update could not be downloaded (${answer.status}).`);
  const total = Number(answer.headers.get("content-length") ?? 0);
  if (total > MAX_BYTES) throw new Error("The update is larger than expected.");
  const hash = createHash("sha256");
  const out = createWriteStream(file, { mode: 0o600 });
  let seen = 0;
  try {
    for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
      seen += chunk.length;
      if (seen > MAX_BYTES) throw new Error("The update is larger than expected.");
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((resolve) => out.once("drain", () => resolve()));
      if (total > 0) onProgress(seen / total);
    }
  } finally {
    await new Promise<void>((resolve) => out.end(() => resolve()));
  }
  if (hash.digest("hex") !== wanted) throw new Error("The update does not match its checksum, so it was not installed.");
}

/** What the app may keep of the engine command it was started with. An app sets `PLURAL_HOST_CMD` to the engine in its
 * own bundle, and an update it starts inherits it: an engine inside an app bundle that is not there any more (a release
 * moved it) is a stale one of the app before, not the person's choice, so the app's own is used instead. */
export function keptHostCommand(configured: string | undefined, exists: (path: string) => boolean): string | undefined {
  if (!configured) return undefined;
  const path = configured.split(/\s+/)[0] ?? "";
  return path.includes(".app/Contents/Resources/") && !exists(path) ? undefined : configured;
}

/** The environment the updated app starts in: the engine command this one set for itself is left behind. */
export function swapEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { PLURAL_HOST_CMD: _own, ...rest } = environment;
  return rest;
}

/** The shell that replaces the app once it has quit: arguments are pid, app, new app, staging folder. A failed swap puts the old app back. */
export const SWAP = `
while kill -0 "$1" 2>/dev/null; do sleep 0.3; done
if mv "$2" "$2.old" && mv "$3" "$2"; then
  rm -rf "$2.old" "$4"
else
  [ -e "$2.old" ] && [ ! -e "$2" ] && mv "$2.old" "$2"
  rm -rf "$4"
fi
open "$2"
`;
