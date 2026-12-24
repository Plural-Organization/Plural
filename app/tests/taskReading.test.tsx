// A colleague's work read in the channel (ADR 0060): where a remark goes on the pull request, what is new after more
// was sent, and who is offered to read.
import type { TeamTask } from "@plural/client";
import { expect, test, vi } from "vitest";
import { filesOf } from "../src/components/hub/tasks/TaskReading";
import { piecesOf, type Story } from "../src/lib/chapters";
import { toSend, type Draft } from "../src/lib/remarks";
import { readable } from "../src/lib/tasks";
import type { WorkFile } from "../src/platform";
import { forTask, moveTo, type Reading } from "../src/state/taskReading";

vi.mock("~/i18n", async () => (await import("./i18nMock")));

const file = (path: string, hunks: string, given: Partial<WorkFile> = {}): WorkFile => ({ path, from: null, group: "modified", staged: false, unstaged: true, added: 1, removed: 1, binary: false, cut: false, text: `--- a/${path}\n+++ b/${path}\n${hunks}`, ...given });
const pieces = piecesOf([file("src/a.ts", "@@ -3,3 +3,3 @@\n one\n-two\n+TWO\n three\n@@ -20,1 +20,2 @@\n end\n+TWO\n"), file("logo.png", "", { binary: true })]);
const draft = (given: Partial<Draft> = {}): Draft => ({ id: "1", path: "src/a.ts", line: null, chapter: null, text: "Why?", ...given });

test("a remark goes to its line, and a removed line to the old side", () => {
  expect(toSend([draft({ line: { kind: "add", text: "TWO", old: null, new: 21 } })], pieces)).toEqual([{ path: "src/a.ts", line: 21, old: false, text: "Why?" }]);
  expect(toSend([draft({ line: { kind: "del", text: "two", old: 4, new: null } })], pieces)).toEqual([{ path: "src/a.ts", line: 4, old: true, text: "Why?" }]);
  expect(toSend([draft({ line: { kind: "ctx", text: "three", old: 5, new: 5 } })], pieces)).toEqual([{ path: "src/a.ts", line: 5, old: false, text: "Why?" }]);
});

test("a remark follows its line when more was sent, and says what it was about when the line is gone", () => {
  const moved = piecesOf([file("src/a.ts", "@@ -3,3 +9,3 @@\n one\n-two\n+TWO\n three\n")]);
  expect(toSend([draft({ line: { kind: "add", text: "TWO", old: null, new: 4 } })], moved)).toEqual([{ path: "src/a.ts", line: 10, old: false, text: "Why?" }]);
  expect(toSend([draft({ line: { kind: "add", text: "  gone()", old: null, new: 4 } })], moved)).toEqual([{ path: "src/a.ts", line: 4, old: true, text: "> gone()\n\nWhy?" }]);
  expect(toSend([draft({ path: "src/left.ts" })], moved)[0]?.text).toBe("> src/left.ts\n\nWhy?");
});

test("a chapter's remark names it at its first change, and mentions nobody", () => {
  expect(toSend([draft({ chapter: "Tell @bob" })], pieces)).toEqual([{ path: "src/a.ts", line: 4, old: true, text: "> Tell @\u200bbob\n\nWhy?" }]);
  expect(toSend([draft({ path: "logo.png" })], pieces.slice(2)), "there is no line to put it on").toEqual([]);
});

test("what came after some of it was read is new, and the other marks stay", () => {
  const none: Reading = { read: [], head: null, known: [], fresh: [], drafts: [] };
  const first = moveTo(none, "h1", ["a", "b"]);
  expect(first).toMatchObject({ head: "h1", known: ["a", "b"], fresh: [] });
  expect(moveTo(first, "h2", ["a", "c"]).fresh, "nothing of it was read").toEqual([]);
  const read = { ...first, read: ["a", "b"] };
  const second = moveTo(read, "h2", ["a", "c"]);
  expect(second).toMatchObject({ read: ["a"], fresh: ["c"] });
  expect(moveTo(second, "h2", ["x"]), "the same commit").toBe(second);
  expect(moveTo(second, "h3", ["a", "c", "d"]).fresh).toEqual(["c", "d"]);
});

test("by file, each file is a place of its own", () => {
  expect(filesOf(pieces).map((section) => [section.title, section.text, section.pieces.length])).toEqual([["a.ts", "src/a.ts", 2], ["logo.png", "logo.png", 1]]);
});

test("the hub gets no more pieces of a chapter than it takes", () => {
  const story: Story = { title: "T", text: "", before: [], after: [], chapters: [{ title: "C", line: "", text: "", pieces: Array.from({ length: 130 }, (_, index) => `p${index}`) }] };
  expect(forTask(story).chapters[0].pieces).toHaveLength(100);
});

test("a colleague's work in review is read, not one's own and not what has no branch", () => {
  const task = { state: "review", repo: "github.com/acme/shop", branch: "plural/t1", taken_by: "a_bob" } as TeamTask;
  expect(readable(task, "a_me")).toBe(true);
  expect([readable(task, "a_bob"), readable({ ...task, state: "taken" }, "a_me"), readable({ ...task, branch: null }, "a_me")]).toEqual([false, false, false]);
});
