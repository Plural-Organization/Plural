// Updating the app: which release counts as newer, which assets are trusted, and that a download is checked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkForUpdate, downloadUpdate, isNewer, keptHostCommand, SWAP, swapEnvironment } from "../electron/update.ts";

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
  const seen: number[] = [];
  await downloadUpdate(info, join(dir, "good.zip"), (fraction) => seen.push(fraction), serve(sum));
  assert.equal(readFileSync(join(dir, "good.zip"), "utf8"), "the app");
  assert.equal(seen.at(-1), 1);
  await assert.rejects(downloadUpdate(info, join(dir, "bad.zip"), () => {}, serve("0".repeat(64))), /checksum/);
  await assert.rejects(downloadUpdate({ ...info, sumUrl: null }, join(dir, "none.zip"), () => {}, serve(sum)), /no checksum/);
});

// The swap runs after the app has quit; `open` is a stand-in that writes down what it was asked to open.
function swap(withNew: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "pl-swap-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "open"), `#!/bin/sh\necho "$1" >> "${dir}/opened"\n`);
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
  // Process 2^31-2 does not exist, so the wait for the app to quit ends at once.
  const done = spawnSync("/bin/sh", ["-c", SWAP, "sh", "2147483646", app, join(staging, "Plural.app"), staging], { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` } });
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
