// Updating the app without an Apple Developer ID. The built-in updater (Squirrel.Mac) needs a signed app, so this one
// takes the release's zip itself: a file the app downloads has no quarantine mark, which is what Gatekeeper reacts to.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { accessSync, constants, createWriteStream, existsSync, mkdtempSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

export const RELEASES_API = "https://api.github.com/repos/Plural-Organization/Plural/releases/latest";
const ASSETS = "https://github.com/Plural-Organization/Plural/releases/download/";
const MAX_BYTES = 1024 * 1024 * 1024;
// A download that stalls is given up, so a later check can start it again. A slow one that moves goes on.
export const STALL_MS = 60_000;
const STAGING = ".Plural-update-";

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
export async function downloadUpdate(info: UpdateInfo, file: string, fetcher: Fetcher = fetch): Promise<void> {
  if (info.sumUrl === null) throw new Error(`Plural ${info.version} has no checksum yet, so the app cannot check the download. Install it from the website.`);
  const sums = await fetcher(info.sumUrl, { signal: AbortSignal.timeout(15_000) });
  const wanted = /^[0-9a-f]{64}/i.exec(sums.ok ? await sums.text() : "")?.[0]?.toLowerCase();
  if (wanted === undefined) throw new Error("The checksum of the update could not be read.");
  const stalled = new AbortController();
  const wait = () => setTimeout(() => stalled.abort(new Error("The update stopped downloading.")), STALL_MS);
  let timer = wait();
  const hash = createHash("sha256");
  try {
    const answer = await fetcher(info.zipUrl, { signal: stalled.signal });
    if (!answer.ok || answer.body === null) throw new Error(`The update could not be downloaded (${answer.status}).`);
    const total = Number(answer.headers.get("content-length") ?? 0);
    if (total > MAX_BYTES) throw new Error("The update is larger than expected.");
    let seen = 0;
    const checked = async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        clearTimeout(timer);
        timer = wait();
        seen += chunk.length;
        if (seen > MAX_BYTES) throw new Error("The update is larger than expected.");
        hash.update(chunk);
        yield chunk;
      }
    };
    await pipeline(answer.body as unknown as AsyncIterable<Uint8Array>, checked, createWriteStream(file, { mode: 0o600 }), { signal: stalled.signal });
  } catch (error) {
    throw stalled.signal.aborted ? stalled.signal.reason : error;
  } finally {
    clearTimeout(timer);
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

/** The shell that replaces the app once it has quit: what it works on comes in its environment (`swapEnvironment`), never in its text. A failed swap puts the old app back. */
export const SWAP = `
while kill -0 "$SWAP_PID" 2>/dev/null; do sleep 0.3; done
# An old app that an earlier swap could not remove is in the way: a move onto it would go inside it.
SWAP_OLD="$SWAP_APP.old"
rm -rf "$SWAP_OLD"
[ -e "$SWAP_OLD" ] && SWAP_OLD="$SWAP_STAGING.old"
if mv "$SWAP_APP" "$SWAP_OLD" && mv "$SWAP_NEW" "$SWAP_APP"; then
  rm -rf "$SWAP_OLD" "$SWAP_STAGING"
else
  [ -e "$SWAP_OLD" ] && [ ! -e "$SWAP_APP" ] && mv "$SWAP_OLD" "$SWAP_APP"
  rm -rf "$SWAP_STAGING"
fi
# What open starts gets this environment, so the script's own names stay behind.
if [ "$SWAP_OPEN" = open ]; then env -u SWAP_PID -u SWAP_APP -u SWAP_NEW -u SWAP_STAGING -u SWAP_OPEN open "$SWAP_APP"; fi
`;

export interface UpdateStatus {
  /** False where the app cannot replace itself: only the installed Mac app can. */
  supported: boolean;
  current: string;
  latest: string | null;
  /** "ready": downloaded and checked, and in place after a restart. */
  stage: "none" | "downloading" | "ready";
  problem: string | null;
}

interface UpdaterOptions {
  supported: boolean;
  current: string;
  arch: string;
  /** The app's own bundle: the new one is unpacked beside it, so swapping them is only a rename. */
  bundle: string;
  unpack: (zip: string, folder: string) => Promise<void>;
  onChange: (status: UpdateStatus) => void;
  fetcher?: Fetcher;
}

/** Finds a newer release and downloads it while the person works. Nothing restarts by itself: the new app takes its place when this one quits. */
export class Updater {
  private latest: string | null = null;
  private problem: string | null = null;
  private ready: { version: string; app: string; staging: string } | null = null;
  private downloading = false;
  private readonly options: UpdaterOptions;

  // Not a parameter property: the tests run this file on plain Node, which only strips types.
  constructor(options: UpdaterOptions) {
    this.options = options;
  }

  status(): UpdateStatus {
    const { supported, current } = this.options;
    // While a newer one downloads, the one a restart installs is still the one before.
    return { supported, current, latest: this.ready?.version ?? this.latest, stage: this.ready !== null ? "ready" : this.downloading ? "downloading" : "none", problem: this.problem };
  }

  /** Asks for the newest release; the download it starts goes on after this returns, and `onChange` tells how it ended. */
  async check(): Promise<UpdateStatus> {
    if (!this.options.supported || this.downloading) return this.status();
    try {
      const info = await checkForUpdate(this.options.current, this.options.arch, this.options.fetcher);
      if (this.downloading) return this.status();
      this.problem = null;
      this.latest = info?.version ?? null;
      // A release taken back is not installed.
      if (info === null) this.drop();
      else if (this.ready?.version !== info.version) void this.download(info);
    } catch (error) {
      this.problem = `Could not check for updates: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.options.onChange(this.status());
    return this.status();
  }

  private async download(info: UpdateInfo): Promise<void> {
    this.downloading = true;
    const parent = dirname(this.options.bundle);
    let staging: string | null = null;
    try {
      try {
        accessSync(parent, constants.W_OK);
      } catch {
        throw new Error(`Plural cannot replace itself in ${parent}. Move it to Applications, or install the new version from the website.`);
      }
      staging = mkdtempSync(join(parent, STAGING));
      const zip = join(staging, "update.zip");
      await downloadUpdate(info, zip, this.options.fetcher);
      await this.options.unpack(zip, staging);
      const app = join(staging, "Plural.app");
      if (!existsSync(join(app, "Contents", "MacOS"))) throw new Error("The update does not contain the app.");
      await rm(zip, { force: true });
      this.drop();
      this.ready = { version: info.version, app, staging };
    } catch (error) {
      if (staging !== null) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      this.problem = error instanceof Error ? error.message : String(error);
    } finally {
      this.downloading = false;
      this.options.onChange(this.status());
    }
  }

  private drop(): void {
    if (this.ready !== null) void rm(this.ready.staging, { recursive: true, force: true }).catch(() => undefined);
    this.ready = null;
  }

  /** Starts the script that puts the new app in place once this one has ended. Called when the app is sure to quit. */
  install(reopen: boolean): void {
    if (this.ready === null) return;
    const { app, staging } = this.ready;
    const env = { ...swapEnvironment(process.env), SWAP_PID: String(process.pid), SWAP_APP: this.options.bundle, SWAP_NEW: app, SWAP_STAGING: staging, SWAP_OPEN: reopen ? "open" : "" };
    spawn("/bin/sh", ["-c", SWAP], { detached: true, stdio: "ignore", env }).unref();
  }

  /** Removes what an app that ended mid-way left beside itself. */
  async clean(): Promise<void> {
    if (!this.options.supported) return;
    const parent = dirname(this.options.bundle);
    try {
      const left = readdirSync(parent).filter((name) => name.startsWith(STAGING));
      await Promise.all(left.map((name) => rm(join(parent, name), { recursive: true, force: true })));
    } catch {
      // Only space is lost; the next start tries again.
    }
  }
}
