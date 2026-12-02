import { useEffect, useRef, useState } from "react";
import { attachCommands, attachKind, attachProblem, fileSize, imageType, isSecretName, shrinkImage, toBase64, type Command, type Projection } from "@plural/client";
import { sha256 } from "../lib/sha256";

// Images reach the model as pictures (a big one is shrunk to fit), PDFs as documents for a model
// that reads them, and any text file as text; the limits are the host's (@plural/client).
const WAIT_MS = 30_000;

export interface Attachment {
  key: string;
  name: string;
  size: number;
  // Empty while the file is still being read and hashed.
  sha256: string;
  preview: string | null;
}

export const base64 = toBase64;

/** Why a file cannot be attached, in words for the person; null when it can. */
export function refusalOf(name: string, data: Uint8Array): string | null {
  const problem = attachProblem(name, data);
  if (problem === null) return null;
  if (problem.reason === "secret") return `${name} looks like a secret file (.env, a key), so it was not attached`;
  if (problem.reason === "unsupported") return `${name} can't be read by the agent: attach images (PNG, JPEG, GIF, WebP), PDFs or text files`;
  const what = problem.kind === "document" ? "PDF" : problem.kind === "image" ? "image" : "text file";
  return `${name} is ${fileSize(data.byteLength)}; a ${what} can be up to ${fileSize(problem.limit)}`;
}

export function useAttachments(projection: Projection, send: (command: Command) => void, notify: (text: string) => void) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const counter = useRef(0);
  const latest = useRef(attachments);
  latest.current = attachments;

  useEffect(() => () => latest.current.forEach((item) => item.preview && URL.revokeObjectURL(item.preview)), []);

  const add = async (file: Blob, name: string): Promise<void> => {
    if (isSecretName(name)) {
      notify(refusalOf(name, new Uint8Array()) ?? name);
      return;
    }
    counter.current += 1;
    const key = `a${counter.current}`;
    const guessImage = file.type.startsWith("image/");
    // The chip shows at once; sending waits until the file is read and hashed.
    setAttachments((current) => [...current, { key, name, size: file.size, sha256: "", preview: guessImage ? URL.createObjectURL(file) : null }]);
    const drop = () =>
      setAttachments((current) => {
        current.filter((item) => item.key === key).forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
        return current.filter((item) => item.key !== key);
      });
    let data = new Uint8Array(await file.arrayBuffer());
    const picture = imageType(data);
    if (picture !== null) {
      // A screenshot too big for the model is shrunk to fit rather than refused.
      data = (await shrinkImage(data, picture)) ?? data;
    }
    const refusal = refusalOf(name, data);
    if (refusal !== null) {
      drop();
      notify(refusal);
      return;
    }
    const isImage = attachKind(data) === "image";
    const hash = await sha256(data);
    setAttachments((current) =>
      current.map((item) => {
        if (item.key !== key) return item;
        if (!isImage && item.preview) URL.revokeObjectURL(item.preview);
        return { ...item, sha256: hash, size: data.byteLength, preview: isImage ? (item.preview ?? URL.createObjectURL(new Blob([data]))) : null };
      }),
    );
    // A big file goes in parts, in order, so no message outgrows a WebSocket frame.
    attachCommands(name, data, hash).forEach((command) => send(command));
  };

  const remove = (key: string) =>
    setAttachments((current) => {
      current.filter((item) => item.key === key).forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
      return current.filter((item) => item.key !== key);
    });

  // An upload is done once its attachment.added event names the id a prompt refers to.
  const ids = async (pending: Attachment[]): Promise<string[] | null> => {
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const added = Object.values(projection.state.attachments);
      const found = pending.map((item) => added.find((meta) => meta.sha256 === item.sha256 && meta.owner_id === projection.meId)?.id);
      if (found.every((id) => id !== undefined)) {
        return found as string[];
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return null;
  };

  const take = (): Attachment[] => {
    const pending = attachments;
    setAttachments([]);
    return pending;
  };

  const release = (sent: Attachment[]) => sent.forEach((item) => item.preview && URL.revokeObjectURL(item.preview));

  return { attachments, ready: attachments.every((item) => item.sha256 !== ""), add, remove, ids, take, release, restore: setAttachments };
}
