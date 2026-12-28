import { statSync } from "node:fs";
import { createServer } from "node:net";

function fileThere(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * How to run the host: what PLURAL_HOST_CMD says, else `plural` from PATH. The variable is a program,
 * or a program and the words before its arguments (`uv run plural`). A path with a space in it is one
 * program when a file is there: an app installed under "Program Files" or a home folder of two words.
 */
export function hostCommand(isFile: (path: string) => boolean = fileThere): string[] {
  const configured = process.env["PLURAL_HOST_CMD"]?.trim();
  if (!configured) return ["plural"];
  return isFile(configured) ? [configured] : configured.split(/\s+/).filter(Boolean);
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });
}
