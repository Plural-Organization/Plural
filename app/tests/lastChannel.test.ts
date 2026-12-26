import { expect, test } from "vitest";
import { channelToOpen, rememberChannel } from "../src/lib/lastChannel.ts";

const CHANNELS = [{ id: "c_general" }, { id: "c_design" }];

test("a page opens the channel looked at last, or the first when that one is gone or was never there", () => {
  const kept = new Map<string, string>();
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  expect(channelToOpen("o_a", CHANNELS, store)).toBe("c_general");
  rememberChannel("o_a", "c_design", store);
  expect(channelToOpen("o_a", CHANNELS, store)).toBe("c_design");
  expect(channelToOpen("o_b", CHANNELS, store)).toBe("c_general");
  expect(channelToOpen("o_a", CHANNELS.slice(0, 1), store)).toBe("c_general");
  expect(channelToOpen("o_a", [], store)).toBeNull();
  expect(channelToOpen("o_a", CHANNELS, { getItem: () => "not json" })).toBe("c_general");
});
