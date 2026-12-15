// The builder only warns about a resource that is missing, and an app without its engine cannot start a session,
// so a build without the frozen host (scripts/build-host.sh desktop/host) stops here.
const { existsSync } = require("node:fs");
const { join } = require("node:path");

exports.default = async function beforePack(context) {
  const name = context.electronPlatformName === "win32" ? "plural.exe" : "plural";
  const host = join(context.packager.projectDir, "host", "plural", name);
  if (!existsSync(host)) throw new Error(`the frozen host is missing: ${host}. Build it with scripts/build-host.sh desktop/host`);
};
