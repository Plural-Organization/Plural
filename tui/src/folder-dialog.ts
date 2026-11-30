import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";

const PROMPT = "Choose the folder Plural will work in";

type Run = (command: string, args: string[]) => Promise<{ code: number; out: string } | null>;

const run: Run = (command, args) =>
  new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      resolve(null);
      return;
    }
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    // A dialog that cannot start (no such program) is "no dialog", not "the person closed it".
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve({ code: code ?? 1, out: out.trim() }));
  });

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The system's own folder dialog: Finder on a Mac, the folder browser on Windows, zenity or kdialog on Linux.
 * A path is the choice, null that the person closed the dialog, and "unavailable" that this computer has none.
 */
export async function pickFolderNative(platform: string = process.platform, exec: Run = run): Promise<string | null | "unavailable"> {
  const attempts: [string, string[]][] =
    platform === "darwin"
      ? [["osascript", ["-e", `POSIX path of (choose folder with prompt "${PROMPT}")`]]]
      : platform === "win32"
        ? [
            [
              "powershell",
              [
                "-NoProfile",
                "-Command",
                `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${PROMPT}'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }`,
              ],
            ],
          ]
        : [
            ["zenity", ["--file-selection", "--directory", `--title=${PROMPT}`]],
            ["kdialog", ["--getexistingdirectory", homedir()]],
          ];
  for (const [command, args] of attempts) {
    const result = await exec(command, args);
    if (result === null) {
      continue;
    }
    return result.code === 0 && result.out !== "" && isFolder(result.out) ? result.out : null;
  }
  return "unavailable";
}

/** Where the agent should work once this person is the host: the dialog, or a typed path when there is no dialog. */
export async function chooseWorkFolder(
  here: string = process.cwd(),
  pick: () => Promise<string | null | "unavailable"> = pickFolderNative,
  ask: (question: string) => Promise<string> = async (question) => {
    const lines = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return await lines.question(question);
    } finally {
      lines.close();
    }
  },
): Promise<string | null> {
  const picked = await pick();
  if (picked !== "unavailable") {
    return picked;
  }
  const typed = (await ask(`Folder the agent works in [${here}]: `)).trim();
  const path = typed === "" ? here : typed.replace(/^~(?=$|\/)/, homedir());
  return isFolder(path) ? path : null;
}
