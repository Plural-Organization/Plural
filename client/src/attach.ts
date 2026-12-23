// What a file needs before it is attached: what it is, whether the host takes it, and the
// file.attach commands that carry it. The rules mirror the host's (src/plural/host/attachments.py
// and security/secrets.py), so a file the host would refuse is refused here, with the reason.
import type { CommandOf } from "./protocol";

type FileAttach = CommandOf<"file.attach">;

export type AttachKind = "image" | "document" | "text";

/** The host's default limits (HostSettings), in bytes. */
export const ATTACH_LIMITS: Readonly<Record<AttachKind, number>> = {
  // Anthropic takes an image of at most 5 MB as base64; a bigger picture is shrunk to fit.
  image: 3_750_000,
  document: 20_000_000,
  // A text file past 256 KB reaches the model cut short, with a note.
  text: 10_000_000,
};

/** How much of a file goes in one file.attach: small enough that a slow link answers it in time, and the
 * biggest file stays under the 64 parts a host takes. */
export const PART_BYTES = 500_000;

const starts = (data: Uint8Array, bytes: readonly number[], at = 0): boolean => bytes.every((byte, index) => data[at + index] === byte);

/** The media type of a PNG, JPEG, GIF or WebP image, judged by its bytes, as the host does. */
export function imageType(data: Uint8Array): string | null {
  if (starts(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(data, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(data, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts(data, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "image/gif";
  if (starts(data, [0x52, 0x49, 0x46, 0x46]) && starts(data, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

function isPdf(data: Uint8Array): boolean {
  const head = data.subarray(0, 1024);
  for (let index = 0; index + 5 <= head.length; index += 1) if (starts(head, [0x25, 0x50, 0x44, 0x46, 0x2d], index)) return true;
  return false;
}

/** Text: UTF-16 with its byte order mark, or anything whose start has no NUL and next to no control bytes. */
function isText(data: Uint8Array): boolean {
  if (starts(data, [0xff, 0xfe]) || starts(data, [0xfe, 0xff])) return true;
  const head = data.subarray(0, 8192);
  if (head.includes(0)) return false;
  const control = head.filter((byte) => byte < 9 || (byte > 13 && byte < 32)).length;
  return control <= head.length / 100;
}

/** What a file is, by its bytes: a picture, a PDF, text, or (null) something the agent cannot read. */
export function attachKind(data: Uint8Array): AttachKind | null {
  if (imageType(data) !== null) return "image";
  if (isPdf(data)) return "document";
  return isText(data) ? "text" : null;
}

const SECRET_NAMES = [/^\.env$/, /^\.env\..+/, /\.pem$/, /\.key$/, /\.p12$/, /^id_rsa/, /^id_ecdsa/, /^id_ed25519/, /^\.netrc$/, /^\.npmrc$/, /^\.pypirc$/];
const ENV_TEMPLATES = new Set(["example", "sample", "template", "dist", "defaults"]);

/** Whether the host refuses a file of this name as a likely secret; .env.example and the like are fine. */
export function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(".env.") && ENV_TEMPLATES.has(lower.split(".").pop() ?? "")) return false;
  return SECRET_NAMES.some((pattern) => pattern.test(name));
}

export type AttachProblem = { reason: "secret" } | { reason: "unsupported" } | { reason: "too_big"; kind: AttachKind; limit: number };

/** Why the host would refuse this file, or null when it takes it. A picture too big is shrunk first. */
export function attachProblem(name: string, data: Uint8Array): AttachProblem | null {
  if (isSecretName(name)) return { reason: "secret" };
  const kind = attachKind(data);
  if (kind === null) return { reason: "unsupported" };
  return data.byteLength > ATTACH_LIMITS[kind] ? { reason: "too_big", kind, limit: ATTACH_LIMITS[kind] } : null;
}

export function toBase64(data: Uint8Array): string {
  let text = "";
  for (let index = 0; index < data.length; index += 0x8000) text += String.fromCharCode(...data.subarray(index, index + 0x8000));
  return btoa(text);
}

/** The file.attach commands for a file: one, or its parts in order when it is too big for one frame. */
export function attachCommands(name: string, data: Uint8Array, sha256: string, partBytes = PART_BYTES): FileAttach[] {
  const parts = Math.max(1, Math.ceil(data.byteLength / partBytes));
  return Array.from({ length: parts }, (_, part) => {
    const chunk = data.subarray(part * partBytes, (part + 1) * partBytes);
    const command: FileAttach = { type: "file.attach", name, content_b64: toBase64(chunk), sha256 };
    return parts === 1 ? command : { ...command, part, parts };
  });
}

/** A file's size the way the composer shows it. */
export function fileSize(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} B`;
}

/**
 * A picture shrunk to fit `limit` bytes, as Claude Code does with big screenshots: its long side
 * to at most 2000 px, then smaller and as JPEG until it fits. Null where there is no canvas or
 * the picture cannot be decoded; a picture already small enough comes back as it is.
 */
export async function shrinkImage(data: Uint8Array, type: string, limit = ATTACH_LIMITS.image): Promise<Uint8Array | null> {
  if (data.byteLength <= limit) return data;
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([data as BlobPart], { type }));
  } catch {
    return null;
  }
  try {
    let side = Math.min(2000, Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const scale = side / Math.max(bitmap.width, bitmap.height);
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      const context = canvas.getContext("2d");
      if (context === null) return null;
      // JPEG has no transparency: a screenshot's clear parts go white rather than black.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
      if (blob.size <= limit) return new Uint8Array(await blob.arrayBuffer());
      side = Math.round(side * 0.75);
    }
    return null;
  } finally {
    bitmap.close();
  }
}
