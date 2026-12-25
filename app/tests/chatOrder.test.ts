import { expect, test, vi } from "vitest";
import type { ChatMessage } from "@plural/client";
import { upsert } from "../src/state/chat.ts";

vi.mock("../src/state/hub", () => ({ hub: () => ({}) }));

const said = (id: string, created_at: string) => ({ id, created_at, body: id }) as ChatMessage;

test("messages that arrive the other way round stand in the order they were written", () => {
  const first = said("first", "2026-12-25T06:28:01.100Z");
  const second = said("second", "2026-12-25T06:28:03Z");
  const shown = upsert(upsert([], second), first);
  expect(shown.map((message) => message.id)).toEqual(["first", "second"]);
  expect(upsert(shown, { ...first, body: "changed" }).map((message) => message.body)).toEqual(["changed", "second"]);
  expect(upsert(shown, said("third", second.created_at)).map((message) => message.id)).toEqual(["first", "second", "third"]);
});
