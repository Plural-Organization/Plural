import { attachCommands } from "./attach";
import type { Command } from "./protocol";
import type { Projection } from "./projection";
import { sha256 } from "./sha256";

const WAIT_MS = 15_000;

/**
 * Sends a file to the host, in parts when it is too big for one frame, and resolves with its attachment id, or
 * null when it never arrives. The hash works where `crypto.subtle` is missing (a page on plain http).
 */
export async function uploadFile(file: Blob, name: string, projection: Projection, send: (command: Command) => void): Promise<string | null> {
  const data = new Uint8Array(await file.arrayBuffer());
  const hash = await sha256(data);
  for (const command of attachCommands(name, data, hash)) send(command);
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const found = Object.values(projection.state.attachments).find((meta) => meta.sha256 === hash && meta.owner_id === projection.meId);
    if (found) return found.id;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return null;
}
