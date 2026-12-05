// Bundles the main process and the preload into CommonJS files Electron loads, and on a Mac with
// Swift, the on-device speech helper the composer's mic falls back to (a universal binary).
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { build } from "esbuild";

const shared = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], logLevel: "warning" };
await build({ ...shared, entryPoints: ["electron/main.ts"], outfile: "dist-electron/main.cjs" });
await build({ ...shared, entryPoints: ["electron/preload.ts"], outfile: "dist-electron/preload.cjs" });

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
