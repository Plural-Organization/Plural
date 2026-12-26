// What is typed and not sent outlives the box it was typed in, so a screen that builds the box again keeps it.
import { beforeEach, expect, test, vi } from "vitest";
import { forgetDrafts, readDraft, writeDraft } from "../src/session/drafts";

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { get length() { return stored.size; }, key: (at: number) => [...stored.keys()][at] ?? null, getItem: (name: string) => stored.get(name) ?? null, setItem: (name: string, value: string) => void stored.set(name, value), removeItem: (name: string) => void stored.delete(name) });
beforeEach(forgetDrafts);

test("the words typed in a session's box are found again by the box that replaces it", () => {
  writeDraft("session:r_1", { value: "fix the login test", quotes: [{ key: 1, text: "line" }] });
  expect(readDraft("session:r_1")).toEqual({ value: "fix the login test", quotes: [{ key: 1, text: "line" }] });
});

test("another session has its own", () => {
  writeDraft("session:r_1", { value: "one", quotes: [] });
  expect(readDraft("session:r_2").value).toBe("");
});

test("a box that was sent empty keeps nothing", () => {
  writeDraft("session:r_1", { value: "one", quotes: [] });
  writeDraft("session:r_1", { value: "", quotes: [] });
  expect(readDraft("session:r_1")).toEqual({ value: "", quotes: [] });
});

test("a box with no place keeps nothing", () => {
  writeDraft(undefined, { value: "lost", quotes: [] });
  expect(readDraft(undefined).value).toBe("");
});

test("only the last few drafts are kept", () => {
  for (let index = 0; index < 60; index++) writeDraft(`session:r_${index}`, { value: `draft ${index}`, quotes: [] });
  expect(readDraft("session:r_0").value).toBe("");
  expect(readDraft("session:r_59").value).toBe("draft 59");
});

test("text pasted aside as a card is kept with the draft, and alone is still a draft", () => {
  writeDraft("session:r_1", { value: "", quotes: [], pastes: [{ key: 1, text: "a long log" }] });
  expect(readDraft("session:r_1").pastes).toEqual([{ key: 1, text: "a long log" }]);
});

test("a draft is there after a reload, and a sent one is not", async () => {
  writeDraft("session:r_1", { value: "half a thought", quotes: [{ key: 1, text: "line" }] });
  writeDraft("session:r_2", { value: "sent", quotes: [] });
  writeDraft("session:r_2", { value: "", quotes: [] });
  vi.resetModules();
  const again = await import("../src/session/drafts");
  expect(again.readDraft("session:r_1")).toEqual({ value: "half a thought", quotes: [{ key: 1, text: "line" }] });
  expect(again.readDraft("session:r_2").value).toBe("");
});
