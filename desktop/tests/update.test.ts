// Updating the app: which release counts as newer, which assets are trusted, and that a download is checked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkForUpdate, downloadUpdate, isNewer, keptHostCommand, STALL_MS, SWAP, swapEnvironment, Updater } from "../electron/update.ts";

// The swap is a shell script for a Mac: the app updates itself there only.
const ON_WINDOWS = process.platform === "win32";

const BASE = "https://github.com/Plural-Organization/Plural/releases/download/v0.5.0/";
const release = (assets: { name: string; browser_download_url: string }[], tag = "v0.5.0") => new Response(JSON.stringify({ tag_name: tag, assets }), { status: 200 });

test("a release is newer by its first three numbers", () => {
  assert.equal(isNewer("0.4.3", "0.4.2"), true);
  assert.equal(isNewer("0.10.0", "0.9.9"), true);
  assert.equal(isNewer("0.4.2", "0.4.2"), false);
  assert.equal(isNewer("0.4.1", "0.4.2"), false);
  assert.equal(isNewer("0.4.2", "0.4.2.dev3"), false);
});

test("an update is the zip of this chip from a release newer than the app", async () => {
  const assets = [
    { name: "Plural-Code-arm64.zip", browser_download_url: `${BASE}Plural-Code-arm64.zip` },
    { name: "Plural-Code-arm64.zip.sha256", browser_download_url: `${BASE}Plural-Code-arm64.zip.sha256` },
    { name: "Plural-Code-x64.zip", browser_download_url: `${BASE}Plural-Code-x64.zip` },
  ];
  const found = await checkForUpdate("0.4.2", "arm64", async () => release(assets));
  assert.deepEqual(found, { version: "0.5.0", zipUrl: `${BASE}Plural-Code-arm64.zip`, sumUrl: `${BASE}Plural-Code-arm64.zip.sha256` });
  assert.equal((await checkForUpdate("0.4.2", "x64", async () => release(assets)))?.sumUrl, null);
  assert.equal(await checkForUpdate("0.5.0", "arm64", async () => release(assets)), null);
  assert.equal(await checkForUpdate("0.4.2", "arm64", async () => release([])), null);
});

test("a download that is not from the project's releases is not offered", async () => {
  const assets = [{ name: "Plural-Code-arm64.zip", browser_download_url: "https://example.com/Plural-Code-arm64.zip" }];
  assert.equal(await checkForUpdate("0.4.2", "arm64", async () => release(assets)), null);
});

test("a download is kept only when it matches its checksum", async () => {
  const body = Buffer.from("the app");
  const sum = createHash("sha256").update(body).digest("hex");
  const info = { version: "0.5.0", zipUrl: `${BASE}a.zip`, sumUrl: `${BASE}a.zip.sha256` };
  const serve = (listed: string) => async (url: string) => (url.endsWith(".sha256") ? new Response(`${listed}  a.zip\n`) : new Response(body, { headers: { "content-length": String(body.length) } }));
  const dir = mkdtempSync(join(tmpdir(), "pl-update-"));
  await downloadUpdate(info, join(dir, "good.zip"), serve(sum));
  assert.equal(readFileSync(join(dir, "good.zip"), "utf8"), "the app");
  await assert.rejects(downloadUpdate(info, join(dir, "bad.zip"), serve("0".repeat(64))), /checksum/);
  await assert.rejects(downloadUpdate({ ...info, sumUrl: null }, join(dir, "none.zip"), serve(sum)), /no checksum/);
});

test("a download that cannot be written ends with the reason", async () => {
  const body = Buffer.alloc(3_000_000);
  const info = { version: "0.5.0", zipUrl: `${BASE}a.zip`, sumUrl: `${BASE}a.zip.sha256` };
  const serve = async (url: string) => new Response(url.endsWith(".sha256") ? "0".repeat(64) : body);
  // A full disk gives the same error to the same place, only later.
  await assert.rejects(downloadUpdate(info, join(tmpdir(), "pl-no-such-folder", "a.zip"), serve), /ENOENT/);
});

test("a slow download goes on while it moves, and one that stalls is given up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const info = { version: "0.5.0", zipUrl: `${BASE}a.zip`, sumUrl: `${BASE}a.zip.sha256` };
  const file = join(mkdtempSync(join(tmpdir(), "pl-update-")), "a.zip");
  const sum = createHash("sha256").update("x".repeat(100)).digest("hex");
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const start = async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (body = controller) });
    const fetcher = async (url: string, init?: RequestInit) => {
      if (url.endsWith(".sha256")) return new Response(sum);
      // As fetch does: the signal ends the body too.
      init!.signal!.addEventListener("abort", () => body.error(init!.signal!.reason));
      return new Response(stream);
    };
    const done = downloadUpdate(info, file, fetcher).then(() => "done", (error: Error) => error.message);
    for (let i = 0; i < 20; i++) await turn();
    return { body, done };
  };
  const slow = await start();
  for (let i = 0; i < 100; i++) {
    slow.body.enqueue(Buffer.from("x"));
    for (let j = 0; j < 5; j++) await turn();
    t.mock.timers.tick(STALL_MS - 1);
  }
  slow.body.close();
  assert.equal(await slow.done, "done");
  const stuck = await start();
  stuck.body.enqueue(Buffer.from("x"));
  await turn();
  t.mock.timers.tick(STALL_MS);
  assert.equal(await stuck.done, "The update stopped downloading.");
});

// The swap runs after the app has quit; `open` is a stand-in that writes down what it was asked to open.
function swap(withNew: boolean, reopen = true, before: (app: string) => void = () => undefined) {
  const dir = mkdtempSync(join(tmpdir(), "pl-swap-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "open"), `#!/bin/sh\necho "$1" >> "${dir}/opened"\nenv | grep ^SWAP_ >> "${dir}/opened"\nexit 0\n`);
  chmodSync(join(bin, "open"), 0o755);
  const app = join(dir, "Plural.app");
  const staging = join(dir, ".staging");
  mkdirSync(app);
  writeFileSync(join(app, "version"), "old");
  mkdirSync(staging);
  if (withNew) {
    mkdirSync(join(staging, "Plural.app"));
    writeFileSync(join(staging, "Plural.app", "version"), "new");
  }
  before(app);
  // Process 2^31-2 does not exist, so the wait for the app to quit ends at once.
  const done = spawnSync("/bin/sh", ["-c", SWAP], { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, SWAP_PID: "2147483646", SWAP_APP: app, SWAP_NEW: join(staging, "Plural.app"), SWAP_STAGING: staging, SWAP_OPEN: reopen ? "open" : "" } });
  return { done, app, staging, opened: existsSync(join(dir, "opened")) ? readFileSync(join(dir, "opened"), "utf8").trim() : null };
}

test("the swap puts the new app in place, removes what is left and opens it", { skip: ON_WINDOWS }, () => {
  const { done, app, staging, opened } = swap(true);
  assert.equal(done.status, 0);
  assert.equal(readFileSync(join(app, "version"), "utf8"), "new");
  assert.equal(existsSync(`${app}.old`), false);
  assert.equal(existsSync(staging), false);
  assert.equal(opened, app);
});

test("an old app that cannot be removed does not stop the next update, nor a swap that fails", { skip: ON_WINDOWS }, () => {
  let locked = "";
  const left = (app: string) => {
    locked = join(`${app}.old`, "Contents");
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, "file"), "");
    chmodSync(locked, 0o500);
  };
  for (const [withNew, version] of [[true, "new"], [false, "old"]] as const) {
    const { app, staging } = swap(withNew, true, left);
    chmodSync(locked, 0o700);
    assert.equal(readFileSync(join(app, "version"), "utf8"), version);
    assert.deepEqual(readdirSync(app), ["version"]);
    assert.deepEqual(readdirSync(join(app, "..")).sort(), ["Plural.app", "Plural.app.old", "bin", "opened"]);
    assert.equal(existsSync(staging), false);
  }
});

test("a swap at an ordinary quit does not open the app again", { skip: ON_WINDOWS }, () => {
  const { done, app, opened } = swap(true, false);
  assert.equal(done.status, 0);
  assert.equal(readFileSync(join(app, "version"), "utf8"), "new");
  assert.equal(opened, null);
});

test("an update downloads by itself, waits for the restart, and gives way to a newer or a withdrawn one", { skip: ON_WINDOWS }, async () => {
  const parent = mkdtempSync(join(tmpdir(), "pl-updater-"));
  const bundle = join(parent, "Plural.app");
  mkdirSync(join(parent, ".Plural-update-left"));
  let newest: string | null = "0.5.0";
  let downloads = 0;
  let sum = "";
  const body = Buffer.from("the app");
  let told = (): void => undefined;
  const updater = new Updater({
    supported: true,
    current: "0.4.0",
    arch: "arm64",
    bundle,
    unpack: async (_zip, folder) => void mkdirSync(join(folder, "Plural.app", "Contents", "MacOS"), { recursive: true }),
    onChange: (status) => {
      if (status.stage === "downloading") return;
      told();
    },
    fetcher: async (url) => {
      if (new URL(url).hostname === "api.github.com") {
        const base = `https://github.com/Plural-Organization/Plural/releases/download/v${newest}/Plural-Code-arm64.zip`;
        return newest === null ? release([], "v0.4.0") : release([{ name: "Plural-Code-arm64.zip", browser_download_url: base }, { name: "Plural-Code-arm64.zip.sha256", browser_download_url: `${base}.sha256` }], `v${newest}`);
      }
      if (url.endsWith(".sha256")) return new Response(sum);
      downloads += 1;
      return new Response(body);
    },
  });
  const staged = () => readdirSync(parent).filter((name) => name.startsWith(".Plural-update-"));
  const next = async () => {
    const done = new Promise<void>((resolve) => (told = resolve));
    const status = await updater.check();
    await done;
    return status;
  };
  await updater.clean();
  assert.deepEqual(staged(), []);
  // A download that does not match says so, leaves nothing, and the next check tries again.
  sum = "0".repeat(64);
  assert.equal((await next()).stage, "downloading");
  assert.equal(updater.status().stage, "none");
  assert.match(updater.status().problem ?? "", /checksum/);
  assert.deepEqual(staged(), []);
  sum = createHash("sha256").update(body).digest("hex");
  await next();
  assert.deepEqual([updater.status().stage, updater.status().latest, updater.status().problem], ["ready", "0.5.0", null]);
  // Checked again, it is not downloaded again.
  await next();
  assert.equal(downloads, 2);
  newest = "0.6.0";
  await next();
  // The first word is the check's own: a restart still installs the one before until the newer one is there.
  assert.deepEqual([updater.status().stage, updater.status().latest], ["ready", "0.5.0"]);
  await new Promise<void>((resolve) => (told = resolve));
  assert.deepEqual([updater.status().stage, updater.status().latest, downloads], ["ready", "0.6.0", 3]);
  newest = null;
  await next();
  assert.deepEqual([updater.status().stage, updater.status().latest], ["none", null]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(staged(), []);
});

test("a swap that cannot move the new app keeps the old one", { skip: ON_WINDOWS }, () => {
  const { app, staging, opened } = swap(false);
  assert.equal(readFileSync(join(app, "version"), "utf8"), "old");
  assert.equal(existsSync(`${app}.old`), false);
  assert.equal(existsSync(staging), false);
  assert.equal(opened, app);
});

test("an engine path the app before left inside its bundle is dropped when it is gone", () => {
  const gone = "/Applications/Plural.app/Contents/Resources/plural-host/plural-host";
  const here = "/Applications/Plural.app/Contents/Resources/plural/plural";
  const exists = (path: string) => path === here || path === "/opt/plural/bin/plural";
  assert.equal(keptHostCommand(gone, exists), undefined);
  assert.equal(keptHostCommand(here, exists), here);
  // The person's own choice stays, even one that is not there.
  assert.equal(keptHostCommand("/opt/plural/bin/plural --verbose", exists), "/opt/plural/bin/plural --verbose");
  assert.equal(keptHostCommand("/missing/plural", exists), "/missing/plural");
  assert.equal(keptHostCommand(undefined, exists), undefined);
});

test("the updated app does not start with the engine command the old one set for itself", () => {
  const environment = swapEnvironment({ PLURAL_HOST_CMD: "/Applications/Plural.app/Contents/Resources/plural/plural", PATH: "/usr/bin", HOME: "/Users/me" });
  assert.deepEqual(environment, { PATH: "/usr/bin", HOME: "/Users/me" });
});
