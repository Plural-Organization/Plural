// A task from another room runs in a session of its own here: one stopped before it began is not asked at all, and
// the session ends with its task unless somebody uses it for more.
import type { JoinLink } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { runTask } from "../src/session/lend.ts";

const { sent, room } = vi.hoisted(() => ({ sent: [] as { type: string }[], room: { events: [] as object[], participants: {} as Record<string, { id: string; connected: boolean }> } }));
vi.mock("~/platform", () => ({ clientInfo: () => ({}) }));
vi.mock("~/shell/computers", () => ({ hostDevice: vi.fn() }));
vi.mock("@plural/client", () => ({
  SessionClient: class {
    status = "online";
    projection = { meId: "p_me", state: { participants: room.participants } };
    async *events() {
      yield* room.events;
    }
    async send(command: { type: string }) {
      sent.push(command);
    }
    close() {}
  },
}));

const accepted = (prompt: string, author = "p_me") => ({ type: "prompt.accepted", prompt_id: prompt, author_id: author, provenance: {} });
const run = [{ type: "session.welcome" }, accepted("p1"), { type: "run.started", prompt_id: "p1", run_id: "r1" }, { type: "message.ended", run_id: "r1", text: "done" }];
const ended = { type: "run.ended", run_id: "r1", reason: "completed" };
const link = {} as JoinLink;
const task = (signal: AbortSignal, alone: () => void) => runTask(link, "Me", "do it", () => undefined, signal, false, alone);

beforeEach(() => {
  sent.length = 0;
  room.events = [...run, ended];
  room.participants = { p_me: { id: "p_me", connected: true } };
});

test("a task stopped while its session was starting is never asked, and the session ends", async () => {
  const stopped = new AbortController();
  stopped.abort();
  const alone = vi.fn();
  await expect(task(stopped.signal, alone)).rejects.toThrow("stopped");
  expect(sent).toEqual([]);
  expect(alone).toHaveBeenCalledOnce();
});

test("the session ends with its report, not while somebody is in it or asked it something more", async () => {
  const alone = vi.fn();
  await expect(task(new AbortController().signal, alone)).resolves.toBe("done");
  expect(alone).toHaveBeenCalledOnce();
  room.participants = { ...room.participants, p_ann: { id: "p_ann", connected: true } };
  await task(new AbortController().signal, alone);
  room.participants = { p_me: { id: "p_me", connected: true }, p_ann: { id: "p_ann", connected: false } };
  room.events = [...run, accepted("p2"), ended];
  await task(new AbortController().signal, alone);
  expect(alone).toHaveBeenCalledOnce();
});
