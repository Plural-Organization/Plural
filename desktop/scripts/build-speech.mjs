// The on-device speech helper the composer's mic falls back to, as one universal binary, for the
// Tauri app (bin/plural-speech). Skipped where there is no Swift.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

if (process.platform === "darwin") {
  mkdirSync("bin", { recursive: true });
  const plist = ["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "native/speech-Info.plist"];
  const slices = ["arm64", "x86_64"].map((arch) => `bin/plural-speech-${arch}`);
  try {
    for (const [index, arch] of ["arm64", "x86_64"].entries()) {
      execFileSync("swiftc", ["-O", "-swift-version", "5", "-target", `${arch}-apple-macos12.0`, "native/speech.swift", "-o", slices[index], ...plist], { stdio: ["ignore", "ignore", "pipe"] });
    }
    execFileSync("lipo", ["-create", ...slices, "-output", "bin/plural-speech"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    console.warn(`skipped the speech helper: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
  } finally {
    for (const slice of slices) rmSync(slice, { force: true });
  }
}
