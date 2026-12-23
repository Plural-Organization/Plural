// What somebody writes in a page outlives a hub that is away, the page and a reload, and is not put over another's text unasked.
import type { ContextChange, ContextEntry } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { changedMeanwhile, dropPage, pageDraft, pageKey, savePage, writePage } from "~/state/pageDrafts";

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { get length() { return stored.size; }, key: (at: number) => [...stored.keys()][at] ?? null, getItem: (name: string) => stored.get(name) ?? null, setItem: (name: string, value: string) => void stored.set(name, value), removeItem: (name: string) => void stored.delete(name) });
beforeEach(() => stored.clear());

const page = (more: Partial<ContextEntry> = {}) => ({ id: "x1", title: "Deploy", body: "one", icon: null, ...more }) as ContextEntry;
const taken = vi.fn(async (_: string, change: ContextChange) => page(change as Partial<ContextEntry>));
const none = () => undefined;

test("text the hub did not take is there after a reload, and is sent then", async () => {
  const key = pageKey("o1", "x1");
  writePage(key, page(), { body: "one two" });
  await savePage(key, page(), () => Promise.reject(new Error("away")), none);
  expect(pageDraft(key)).toMatchObject({ mine: { body: "one two" }, saving: false, problem: new Error("away") });
  vi.resetModules();
  const again = await import("~/state/pageDrafts");
  expect(again.pageDraft(key)).toMatchObject({ mine: { body: "one two" }, problem: null });
  await again.savePage(key, page(), taken, none);
  expect(taken).toHaveBeenLastCalledWith("x1", { body: "one two" });
  expect(again.pageDraft(key)).toBeNull();
  expect(stored.size).toBe(0);
  dropPage(key);
});

test("what is typed while a save is on its way stays, and goes with the next one", async () => {
  let answer!: (entry: ContextEntry) => void;
  writePage("k2", page(), { title: "Deploying", body: "a" });
  const saving = savePage("k2", page(), () => new Promise((resolve) => (answer = resolve)), none);
  writePage("k2", page(), { body: "ab" });
  answer(page({ title: "Deploying", body: "a" }));
  await saving;
  expect(pageDraft("k2")).toMatchObject({ mine: { body: "ab" }, was: { body: "a" }, saving: false });
  expect(changedMeanwhile(pageDraft("k2")!, page({ title: "Deploying", body: "a" }))).toBe(false);
});

test("text another person changed meanwhile is written over only when asked; another field of theirs is no matter", async () => {
  writePage("k3", page(), { body: "mine" });
  const theirs = page({ body: "theirs" });
  expect(changedMeanwhile(pageDraft("k3")!, page({ title: "Renamed" }))).toBe(false);
  expect(changedMeanwhile(pageDraft("k3")!, page({ body: "mine" }))).toBe(false);
  expect(changedMeanwhile(pageDraft("k3")!, theirs)).toBe(true);
  const send = vi.fn(taken);
  await savePage("k3", theirs, send, none);
  expect(send).not.toHaveBeenCalled();
  expect(pageDraft("k3")!.mine).toEqual({ body: "mine" });
  await savePage("k3", theirs, send, none, true);
  expect(send).toHaveBeenCalledWith("x1", { body: "mine" });
  expect(pageDraft("k3")).toBeNull();
});

test("a page typed back to what the hub has has nothing to send", () => {
  writePage("k4", page(), { body: "one!" });
  writePage("k4", page(), { body: "one" });
  expect(pageDraft("k4")).toBeNull();
});
