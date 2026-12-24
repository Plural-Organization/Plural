// The files of a task go to the room before its first prompt.
import type { TaskStart, TeamTaskFile } from "@plural/client";
import { expect, test, vi } from "vitest";

// A room as the client sees it: what it holds changes only when its events are read.
const room = vi.hoisted(() => ({ sent: [] as { type: string; name?: string; sha256?: string; attachments?: string[] }[], attachments: {} as Record<string, { id: string; sha256: string }> }));

vi.mock("~/state/inboxRun", () => ({
  inRoom: (_link: unknown, _name: string, use: (client: unknown, events: unknown) => Promise<unknown>) => {
    let read = 0;
    const next = async () => {
      const command = room.sent[read];
      if (command === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      else {
        read += 1;
        if (command.type === "file.attach") room.attachments[`at_${command.name}`] = { id: `at_${command.name}`, sha256: command.sha256! };
      }
      return { done: false, value: null };
    };
    const send = (command: (typeof room.sent)[number]) => Promise.resolve(void room.sent.push(command));
    return use({ send, projection: { sandbox: false, state: { attachments: room.attachments } } }, { next });
  },
}));
vi.mock("~/state/attachments", () => ({
  attachmentBytes: (id: string) => (id === "att_gone" ? Promise.reject(new Error("gone")) : Promise.resolve(new TextEncoder().encode(`the text of ${id}`))),
}));

const file = (id: string, name: string) => ({ file: { id, name } }) as TeamTaskFile;

test("the agent gets the files with the task, and what did not come is named", async () => {
  const { sendTaskStart } = await import("~/state/taskRun");
  const start = { type: "task.start", mode: "default" } as TaskStart;
  const ran = await sendTaskStart({} as never, "me", start, [file("att_1", "a.log"), file("att_gone", "b.log"), file("att_2", "c.md")]);
  expect(ran).toEqual({ mode: "default", left: ["b.log"] });
  expect(room.sent.at(-1)).toMatchObject({ type: "task.start", attachments: ["at_a.log", "at_c.md"] });
}, 4000);
