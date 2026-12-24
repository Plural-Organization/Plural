// The first prompt of a session made for a task: the text its person read, sent once the room is ready (ADR 0057).
import { attachCommands, imageType, sha256, shrinkImage, waitForAttachment, type JoinLink, type SessionClient, type TaskStart, type TeamTaskFile } from "@plural/client";
import { forAgent, IMAGE_LIMIT } from "~/lib/taskFiles";
import { attachmentBytes } from "./attachments";
import { inRoom } from "./inboxRun";

/** The task's files as the hub has them; one that does not come is only named. */
export async function fetchFiles(files: readonly TeamTaskFile[]): Promise<{ given: { name: string; data: Uint8Array }[]; left: string[] }> {
  const found = await Promise.all(files.map(async ({ file }) => ({ name: file.name, data: await attachmentBytes(file.id).catch(() => null) })));
  const { given, left } = forAgent(found.filter((file): file is { name: string; data: Uint8Array } => file.data !== null));
  return { given, left: [...found.filter((file) => file.data === null).map((file) => file.name), ...left] };
}

/**
 * Sends it with the `files` that were on screen, which the agent gets as data and not as its person's words, and answers the mode it runs in. Whether this computer can keep commands in a sandbox is known only in
 * the room; where it cannot, the agent asks before each change instead, which is never less than was allowed.
 */
export function sendTaskStart(link: JoinLink, name: string, start: TaskStart, files: readonly TeamTaskFile[] = []): Promise<{ mode: TaskStart["mode"]; left: string[] }> {
  return inRoom(link, name, async (client) => {
    const { given, left } = await fetchFiles(files);
    const attachments: string[] = [];
    for (const file of given) {
      const type = imageType(file.data);
      const data = type === null ? file.data : await shrinkImage(file.data, type, IMAGE_LIMIT);
      const id = data === null ? null : await attach(client, file.name, data).catch(() => null);
      if (id === null) left.push(file.name);
      else attachments.push(id);
    }
    const mode = start.mode === "sandbox" && !client.projection.sandbox ? "default" : start.mode;
    await client.send({ ...start, mode, ...(attachments.length === 0 ? {} : { attachments: attachments as NonNullable<TaskStart["attachments"]> }) });
    return { mode, left };
  });
}

async function attach(client: SessionClient, name: string, data: Uint8Array): Promise<string | null> {
  const hash = await sha256(data);
  for (const command of attachCommands(name, data, hash)) await client.send(command);
  return waitForAttachment(client.projection, hash);
}
