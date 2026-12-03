// Files and screenshots on their way into a prompt. Each is read, checked against the host's
// rules, sent with file.attach (in parts when it is big), and ready once the room's
// attachment.added names its id. Images reach the model as pictures, a big screenshot shrunk to
// fit; PDFs as documents for a model that reads them; any text file as text.
import { ATTACH_LIMITS, attachCommands, attachKind, attachProblem, imageType, isSecretName, shrinkImage, type Command, type Projection } from "@plural/client";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";

export const IMAGE_LIMIT = ATTACH_LIMITS.image;
export const FILE_LIMIT = ATTACH_LIMITS.text;
export const PDF_LIMIT = ATTACH_LIMITS.document;
// A big file takes a while to go up in parts; the host confirms it once the last is in.
const WAIT_MS = 30_000;

export type AttachmentStatus = "reading" | "uploading" | "ready" | "error";

export interface Attachment {
  key: string;
  name: string;
  size: number;
  image: boolean;
  /** An object URL of the picture, for an image. */
  preview: string | null;
  status: AttachmentStatus;
  sha256: string;
  id: string | null;
  error: string | null;
}

/** Why a file cannot go to the agent, in words for the person; null when it can. */
export function refusal(name: string, data: Uint8Array): string | null {
  const problem = attachProblem(name, data);
  if (problem === null) return null;
  if (problem.reason === "secret") return t("Looks like a secret file (.env, a key), so it stays on this computer");
  if (problem.reason === "unsupported") return t("The agent can't read this kind of file. Attach images, PDFs or text files.");
  const limit = megabytes(problem.limit);
  if (problem.kind === "image") return t("Too big: images can be up to {limit}", { limit });
  if (problem.kind === "document") return t("Too big: PDFs can be up to {limit}", { limit });
  return t("Too big: text files can be up to {limit}", { limit });
}

async function sha256(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function megabytes(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} B`;
}

/** A pasted screenshot arrives as image.png; give it a name that says when it was taken. */
function nameOf(file: File): string {
  if (file.name && file.name !== "image.png" && file.name !== "blob") return file.name;
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, "0");
  const ext = file.type === "image/jpeg" ? "jpg" : file.type.startsWith("image/") ? file.type.slice(6) : "png";
  return `screenshot-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.${ext}`;
}

/** `adopt` takes the picture of each image as it is sent, so the message shows the local bytes at once. */
export function useAttachments(projection: Projection, request: (command: Command) => Promise<void>, adopt?: (attachmentId: string, url: string) => void) {
  const [items, setItems] = useState<Attachment[]>([]);
  const counter = useRef(0);
  const retries = useRef(new Map<string, () => Promise<void>>());
  const latest = useRef(items);
  latest.current = items;

  // Previews not sent are freed when the session closes; sent ones belong to the session's pictures.
  useEffect(() => () => latest.current.forEach((item) => item.preview && URL.revokeObjectURL(item.preview)), []);

  const patch = (key: string, changes: Partial<Attachment>) => setItems((current) => current.map((item) => (item.key === key ? { ...item, ...changes } : item)));

  const findId = (hash: string): string | null =>
    Object.values(projection.state.attachments).find((meta) => meta.sha256 === hash && meta.owner_id === projection.meId)?.id ?? null;

  const upload = async (key: string, name: string, data: Uint8Array, hash: string) => {
    patch(key, { status: "uploading", error: null });
    try {
      // In order, one at a time: the host puts a big file together from its parts.
      for (const command of attachCommands(name, data, hash)) await request(command);
    } catch (error) {
      patch(key, { status: "error", error: error instanceof Error ? error.message : String(error) });
      return;
    }
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const id = findId(hash);
      if (id !== null) {
        patch(key, { status: "ready", id });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    patch(key, { status: "error", error: t("The host did not confirm the upload.") });
  };

  const add = async (file: File) => {
    counter.current += 1;
    const key = `a${counter.current}`;
    const name = nameOf(file);
    const guessImage = file.type.startsWith("image/");
    const preview = guessImage ? URL.createObjectURL(file) : null;
    const base: Attachment = { key, name, size: file.size, image: guessImage, preview, status: "reading", sha256: "", id: null, error: null };
    setItems((current) => [...current, base]);
    const fail = (error: string) => patch(key, { status: "error", error });
    // A secret is refused before it is even read.
    if (isSecretName(name)) {
      fail(refusal(name, new Uint8Array()) ?? "");
      return;
    }
    let data: Uint8Array;
    try {
      data = new Uint8Array(await file.arrayBuffer());
    } catch {
      fail(t("Could not read this file."));
      return;
    }
    const picture = imageType(data);
    if (picture !== null && data.byteLength > IMAGE_LIMIT) {
      // A big screenshot is shrunk to fit the model, as Claude Code does, rather than refused.
      const smaller = await shrinkImage(data, picture);
      if (smaller !== null) {
        data = smaller;
        patch(key, { size: data.byteLength });
      }
    }
    const problem = refusal(name, data);
    if (problem !== null) {
      fail(problem);
      return;
    }
    const image = attachKind(data) === "image";
    if (!image && preview) {
      URL.revokeObjectURL(preview);
      patch(key, { image: false, preview: null });
    }
    if (image && !preview) patch(key, { preview: URL.createObjectURL(new Blob([data as BlobPart])) });
    const hash = await sha256(data);
    patch(key, { sha256: hash, image });
    const known = findId(hash);
    if (known !== null) {
      patch(key, { status: "ready", id: known });
      return;
    }
    // Kept for a retry.
    retries.current.set(key, () => upload(key, name, data, hash));
    await upload(key, name, data, hash);
  };

  const retry = (key: string) => void retries.current.get(key)?.();

  const remove = (key: string) =>
    setItems((current) => {
      current.filter((item) => item.key === key).forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
      retries.current.delete(key);
      return current.filter((item) => item.key !== key);
    });

  /** Hands over the ready ids and clears the tray; the pictures stay for the sent message. */
  const take = (): string[] => {
    const ready = items.filter((item) => item.status === "ready" && item.id !== null);
    ready.forEach((item) => (item.image && item.preview && adopt ? adopt(item.id!, item.preview) : item.preview && URL.revokeObjectURL(item.preview)));
    items.filter((item) => item.status === "error").forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
    retries.current.clear();
    setItems([]);
    return ready.map((item) => item.id!);
  };

  const busy = items.some((item) => item.status === "reading" || item.status === "uploading");
  const ready = items.filter((item) => item.status === "ready").length;
  const ids = items.filter((item) => item.status === "ready" && item.id !== null).map((item) => item.id!);
  return { items, ids, add: (files: File[]) => files.forEach((file) => void add(file)), remove, retry, take, busy, ready };
}

export type Attachments = ReturnType<typeof useAttachments>;
