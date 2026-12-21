// The builder only warns about a resource that is missing, and an app without its engine cannot start a session,
// so a build without the frozen host (scripts/build-host.sh desktop/host) stops here. So does one without the
// terminal's native part, which npm leaves out quietly when it does not build.
const { existsSync } = require("node:fs");
const { join } = require("node:path");

exports.default = async function beforePack(context) {
  const name = context.electronPlatformName === "win32" ? "plural.exe" : "plural";
  const host = join(context.packager.projectDir, "host", "plural", name);
  if (!existsSync(host)) throw new Error(`the frozen host is missing: ${host}. Build it with scripts/build-host.sh desktop/host`);
  const pty = join(context.packager.projectDir, "dist-electron", "pty");
  const arch = { 1: "x64", 3: "arm64" }[context.arch];
  const built = [join(pty, "build", "Release", "pty.node"), join(pty, "prebuilds", `${context.electronPlatformName}-${arch}`, "pty.node")];
  if (!built.some(existsSync)) throw new Error(`the terminal's native part is missing for ${context.electronPlatformName}-${arch}: node-pty did not install or build`);
};
