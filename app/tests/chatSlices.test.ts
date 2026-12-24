// The shell reads the chat by parts (useChat), which only works while a part keeps its identity until
// an event changes it: typing in a channel must not look like a new roster or a new unread list.
import type { HubEventPage } from "@plural/client";
import { expect, test, vi } from "vitest";
import { OrgChat } from "../src/state/chat.ts";
import { hub } from "../src/state/hub.ts";

vi.mock("../src/state/hub", () => ({ hub: vi.fn() }));

const page = (items: unknown[]): HubEventPage => ({ items, cursor: "c", reset: false }) as unknown as HubEventPage;

test("a typing mark changes the typing part and nothing else", () => {
  const chat = new OrgChat("org_1", () => undefined);
  const before = chat.snapshot();
  (chat as unknown as { apply: (page: HubEventPage) => void }).apply(page([{ kind: "typing", account_id: "a_2", channel_id: "ch_1", topic_id: null }]));
  const after = chat.snapshot();
  expect(after.typing).not.toBe(before.typing);
  for (const part of ["profiles", "topics", "unread", "entries", "consents", "conversations", "threads"] as const) expect(after[part]).toBe(before[part]);
});

test("a changed task asks an open list again, not the roster", () => {
  const roster = vi.fn();
  const chat = new OrgChat("org_1", roster);
  const before = chat.snapshot();
  (chat as unknown as { apply: (page: HubEventPage) => void }).apply(page([{ kind: "task", id: "tk_1", channel_id: "ch_1" }]));
  expect(chat.snapshot().tasksAt).toBe(before.tasksAt + 1);
  expect(chat.snapshot().unread).toBe(before.unread);
  expect(roster).not.toHaveBeenCalled();
});
