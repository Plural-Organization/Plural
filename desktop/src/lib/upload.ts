// Sends a file to the host and resolves with its attachment id, or null when it never arrives,
// as the web client does (web/src/lib/upload.ts). The app page is a secure context, so it hashes
// with crypto.subtle.
import type { Command, Projection } from "@plural/client";

const WAIT_MS = 15_000;

export async function upload(file: Blob, name: string, projection: Projection, send: (command: Command) => void): Promise<string | null> {
  const data = new Uint8Array(await file.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  send({ type: "file.attach", name, content_b64: base64(data), sha256: hash });
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const found = Object.values(projection.state.attachments).find((meta) => meta.sha256 === hash && meta.owner_id === projection.meId);
    if (found) return found.id;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return null;
}

function base64(data: Uint8Array): string {
  let text = "";
  for (let index = 0; index < data.length; index += 0x8000) text += String.fromCharCode(...data.subarray(index, index + 0x8000));
  return btoa(text);
}
