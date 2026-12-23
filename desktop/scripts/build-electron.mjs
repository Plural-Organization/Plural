// Bundles the main process and the preload into CommonJS files Electron loads, and on a Mac with
// Swift, the on-device speech helper the composer's mic falls back to (a universal binary).
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const shared = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], logLevel: "warning" };
await build({ ...shared, entryPoints: ["electron/main.ts"], outfile: "dist-electron/main.cjs" });
await build({ ...shared, entryPoints: ["electron/preload.ts"], outfile: "dist-electron/preload.cjs" });

// The terminal's native part (node-pty) goes beside the app, not into its archive: it starts programs of its
// own (`spawn-helper`, OpenConsole), and a program cannot be started from inside an archive.
const pty = "dist-electron/pty";
rmSync(pty, { recursive: true, force: true });
let ptySource = null;
try {
  ptySource = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
} catch {
  console.warn("skipped the terminal: node-pty is not installed");
}
if (ptySource !== null) {
  for (const file of ["package.json", "LICENSE"]) cpSync(join(ptySource, file), join(pty, file));
  cpSync(join(ptySource, "lib"), join(pty, "lib"), { recursive: true, filter: (path) => !/\.map$|\.test\.js$/.test(path) });
  // A paste longer than the program has read waits for room: node-pty asks again on every turn of the event loop,
  // which holds a whole core for as long as the program reads nothing. A hundred times a second is enough.
  const writer = join(pty, "lib", "unixTerminal.js");
  let code = readFileSync(writer, "utf8");
  for (const [from, to] of [
    ["setImmediate(function () { return _this._processWriteQueue(); })", "setTimeout(function () { return _this._processWriteQueue(); }, 10)"],
    ["clearImmediate(this._writeImmediate)", "clearTimeout(this._writeImmediate)"],
  ]) {
    if (code.split(from).length !== 2) throw new Error(`node-pty changed: ${from} is not in unixTerminal.js once`);
    code = code.replace(from, to);
  }
  writeFileSync(writer, code);
  // Built on this computer (Linux has no prebuilt one), else the prebuilt ones of this system, every architecture.
  if (existsSync(join(ptySource, "build", "Release", "pty.node"))) cpSync(join(ptySource, "build", "Release", "pty.node"), join(pty, "build", "Release", "pty.node"));
  for (const arch of ["arm64", "x64"]) {
    const name = join("prebuilds", `${process.platform}-${arch}`);
    if (!existsSync(join(ptySource, name))) continue;
    cpSync(join(ptySource, name), join(pty, name), { recursive: true, filter: (path) => !path.endsWith(".pdb") });
    // The package ships it without the right to run, and then no terminal starts.
    if (existsSync(join(pty, name, "spawn-helper"))) chmodSync(join(pty, name, "spawn-helper"), 0o755);
  }
}

if (process.platform === "darwin") {
  // One binary for both Apple silicon and Intel, so the x64 build of the app carries a helper
  // that runs on an Intel Mac, whichever Mac built it.
  const plist = ["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "native/speech-Info.plist"];
  const slices = ["arm64", "x86_64"].map((arch) => `dist-electron/plural-speech-${arch}`);
  try {
    for (const [index, arch] of ["arm64", "x86_64"].entries()) {
      execFileSync(
        "swiftc",
        ["-O", "-swift-version", "5", "-target", `${arch}-apple-macos12.0`, "native/speech.swift", "-o", slices[index], ...plist],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
    }
    execFileSync("lipo", ["-create", ...slices, "-output", "dist-electron/plural-speech"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    console.warn(`skipped the speech helper: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
  } finally {
    for (const slice of slices) rmSync(slice, { force: true });
  }
}
