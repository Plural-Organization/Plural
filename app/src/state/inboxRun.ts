// Putting a colleague's item to work in a room this computer hosts, and reading what a read-only draft came to
// (ADR 0026). Each call uses a connection of its own, so it does not depend on which session is open.
import { SessionClient, type Command, type Event, type JoinLink } from "@plural/client";
import { DraftWatch } from "./inboxDraft";
import { clientInfo } from "~/platform";
import { hostDevice } from "~/shell/computers";

export type InboxStart = Extract<Command, { type: "inbox.start" }>;

/** Connects, waits until the room is ready, and runs `use`; always closes the connection. */
export async function inRoom<T>(link: JoinLink, name: string, use: (client: SessionClient, events: AsyncIterator<Event>) => Promise<T>): Promise<T> {
  const client = new SessionClient(link, { name, client: clientInfo(), device: hostDevice });
  const events = client.events()[Symbol.asyncIterator]();
  try {
    while (!client.projection.ready) {
      const next = await events.next();
      if (next.done) throw new Error("The session closed before it was ready.");
    }
    return await use(client, events);
  } finally {
    client.close();
  }
}

/** Sends the item to the room; resolves when the host has taken it, rejects with its reason when it refuses. */
export function sendOnce(link: JoinLink, name: string, command: Command): Promise<void> {
  return inRoom(link, name, (client) => client.send(command));
}

/** Asks the room's own agent, read-only, for a draft reply, and waits for it; `signal` stops the wait. */
export function draftIn(link: JoinLink, name: string, start: InboxStart, signal?: AbortSignal): Promise<string> {
  const requestId = start.client_request_id;
  if (requestId === undefined || requestId === null || start.mode !== "draft") throw new Error("a draft needs its request id");
  return inRoom(link, name, async (client, events) => {
    const watch = new DraftWatch(requestId);
    await client.send(start);
    const stopped = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("Stopped.")), { once: true }));
    for (;;) {
      const next = await Promise.race([events.next(), stopped]);
      if (next.done) throw new Error("The session closed before the draft was written.");
      const found = watch.feed(next.value);
      if (found !== null) {
        if ("error" in found) throw new Error(found.error);
        return found.text;
      }
    }
  });
}
