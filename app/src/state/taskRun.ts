// The first prompt of a session made for a task: the text its person read, sent once the room is ready (ADR 0057).
import type { JoinLink, TaskStart } from "@plural/client";
import { inRoom } from "./inboxRun";

/**
 * Sends it, and answers the mode it runs in. Whether this computer can keep commands in a sandbox is known only in
 * the room; where it cannot, the agent asks before each change instead, which is never less than was allowed.
 */
export function sendTaskStart(link: JoinLink, name: string, start: TaskStart): Promise<TaskStart["mode"]> {
  return inRoom(link, name, async (client) => {
    const mode = start.mode === "sandbox" && !client.projection.sandbox ? "default" : start.mode;
    await client.send({ ...start, mode });
    return mode;
  });
}
