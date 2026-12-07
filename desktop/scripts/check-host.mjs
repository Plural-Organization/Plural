// A release build needs what the app carries: its engine (an app without one cannot start a session)
// and, on a Mac, the speech helper. Checked before the build, as the Electron build's before-pack did.
import { existsSync } from "node:fs";

const needed = [["host/plural-host/plural-host", "the frozen host: build it with scripts/build-host.sh desktop/host"]];
if (process.platform === "darwin") needed.push(["bin/plural-speech", "the speech helper: node scripts/build-speech.mjs (needs Swift)"]);
const missing = needed.filter(([path]) => !existsSync(path));
for (const [path, what] of missing) console.error(`desktop/${path} is missing, ${what}`);
if (missing.length > 0) process.exit(1);
