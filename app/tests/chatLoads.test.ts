// A page of a chat, or the people of an organization, that did not load once is asked for again.
import type { ChatMessage } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { OrgChat } from "../src/state/chat.ts";

const api = vi.hoisted(() => ({ messages: vi.fn(), send: vi.fn(), events: vi.fn(), profile: vi.fn(), profiles: vi.fn(), roomRequestsIn: vi.fn(), conversations: vi.fn(), connectorConsents: vi.fn() }));
vi.mock("../src/state/hub", () => ({ hub: () => api }));

const message = (id: string) => ({ id, channel_id: "c1", topic_id: null, reactions: [] }) as unknown as ChatMessage;
const none = { items: [] };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  api.roomRequestsIn.mockResolvedValue(none);
  api.conversations.mockResolvedValue(none);
  api.connectorConsents.mockResolvedValue(none);
  api.profiles.mockResolvedValue([]);
});

test("a first page that failed says so, and opens when asked again", async () => {
  const chat = new OrgChat("o1", () => undefined);
  api.messages.mockRejectedValueOnce(new Error("away")).mockResolvedValue({ items: [message("m1")], before: "b" });
  await chat.open("c1");
  expect(chat.snapshot()).toMatchObject({ failed: { c1: true } });
  await chat.open("c1");
  expect(chat.snapshot()).toMatchObject({ failed: { c1: false }, threads: { c1: { loading: false, before: "b" } } });
});

test("an older page that failed can be asked for again", async () => {
  const chat = new OrgChat("o1", () => undefined);
  api.messages.mockResolvedValueOnce({ items: [message("m2")], before: "b" }).mockRejectedValueOnce(new Error("away")).mockResolvedValue({ items: [message("m1")], before: null });
  await chat.open("c1");
  await chat.older("c1");
  expect(chat.snapshot()).toMatchObject({ failed: { c1: true }, threads: { c1: { loading: false } } });
  await chat.older("c1");
  expect(chat.snapshot().threads.c1!.items.map((item) => item.id)).toEqual(["m1", "m2"]);
});

test("people that did not load come with the next poll, which also loads the chat on screen", async () => {
  const chat = new OrgChat("o2", () => undefined);
  api.profile.mockRejectedValueOnce(new Error("away")).mockResolvedValue({ account_id: "a1" });
  api.messages.mockRejectedValueOnce(new Error("away")).mockResolvedValue({ items: [message("m1")], before: null });
  api.events.mockResolvedValueOnce({ items: [], cursor: "1" }).mockResolvedValueOnce({ items: [], cursor: "2" }).mockResolvedValueOnce({ items: [], cursor: "3" }).mockReturnValue(new Promise(() => undefined));
  chat.look("c1", true);
  await chat.open("c1");
  chat.start();
  await vi.waitFor(() => expect(chat.snapshot()).toMatchObject({ live: true, me: { account_id: "a1" }, threads: { c1: { items: [{ id: "m1" }] } } }));
  // While they are missing the poll is short.
  expect(api.events.mock.calls.map((call) => call[2])).toEqual([undefined, 3, 25, 25]);
  chat.stop();
});

test("a message sent again after no answer keeps its key, and the same words said later get a new one", async () => {
  const chat = new OrgChat("o1", () => undefined);
  const said = { body: "hi", replyTo: null, mentions: [], attachments: [] };
  api.send.mockRejectedValueOnce(Object.assign(new Error("the hub did not answer"), { status: 502 })).mockResolvedValue(message("m1"));
  await expect(chat.send("c1", null, said)).rejects.toThrow();
  await chat.send("c1", null, said);
  await chat.send("c1", null, said);
  const [first, again, later] = api.send.mock.calls.map((call) => call[2] as string);
  expect(again).toBe(first);
  expect(later).not.toBe(first);
});

test("a message the hub refused is a new one when it is sent again", async () => {
  const chat = new OrgChat("o1", () => undefined);
  const said = { body: "hi", replyTo: null, mentions: [], attachments: [] };
  api.send.mockRejectedValueOnce(Object.assign(new Error("archived"), { status: 409 })).mockResolvedValue(message("m1"));
  await expect(chat.send("c1", null, said)).rejects.toThrow();
  await chat.send("c1", null, said);
  expect(api.send.mock.calls[1]![2]).not.toBe(api.send.mock.calls[0]![2]);
});
