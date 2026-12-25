// A change told in chapters (ADR 0060): what the agent is asked, and that no hunk is lost whatever it answers.
import { expect, test } from "vitest";
import { isOld, isQuiet, isRead, piecesOf, readStory, storyPrompt, storyText, tell } from "../src/lib/chapters";
import type { WorkFile } from "../src/platform";

const hunk = (at: number, ...lines: string[]) => `@@ -${at},${lines.filter((line) => !line.startsWith("+")).length} +${at},${lines.filter((line) => !line.startsWith("-")).length} @@\n${lines.join("\n")}\n`;
const file = (path: string, ...hunks: string[]): WorkFile => ({ path, from: null, group: "modified", staged: false, unstaged: true, added: 1, removed: 0, binary: false, cut: false, text: `--- a/${path}\n+++ b/${path}\n${hunks.join("")}` });
const chapter = (title: string, hunks: unknown) => ({ title, line: `${title}!`, text: `Why ${title}.`, hunks });
const answer = (chapters: unknown[], more = {}) => `Here:\n\`\`\`json\n${JSON.stringify({ title: "Refunds from the order", text: "It was by hand.", before: ["Order"], after: ["Order", "Refund"], chapters, ...more })}\n\`\`\``;

const files = [file("src/a.ts", hunk(1, "-one", "+two"), hunk(40, "+forty")), file("src/b.ts", hunk(5, " x", "+five")), file("tests/a.test.ts", hunk(1, "+test"))];
const all = piecesOf(files);
const loud = all.filter((piece) => !isQuiet(piece.file.path));

test("a change is cut into hunks, and a file without any is a piece of its own", () => {
  expect(all.map((piece) => [piece.file.path, piece.added, piece.removed])).toEqual([["src/a.ts", 1, 1], ["src/a.ts", 1, 0], ["src/b.ts", 1, 0], ["tests/a.test.ts", 1, 0]]);
  const odd = piecesOf([{ ...file("logo.png"), binary: true, text: "" }, { ...file("moved.ts"), from: "old.ts", group: "added", text: "" }, { ...file("long.ts", hunk(1, "+x")), cut: true }]);
  expect(odd.map((piece) => piece.hunk)).toEqual([null, null, null]);
  const twice = piecesOf([file("a.ts", hunk(1, "+same"), hunk(9, "+same"))]);
  expect(new Set(twice.map((piece) => piece.key)).size).toBe(2);
});

test("the agent sees every hunk by number, and of the quiet files only the names", () => {
  const prompt = storyPrompt(loud, [all[3]!], "Russian");
  for (const part of ["[1] @@ -1", "[2] @@ -40", "[3] @@ -5", "+forty", "## src/b.ts (changed)", "tests/a.test.ts", "3 hunks", "Russian"]) expect(prompt).toContain(part);
  expect(prompt).not.toContain("+test");
});

test("a change too long for one question still names every hunk", () => {
  const long = piecesOf(Array.from({ length: 60 }, (_, at) => file(`src/f${at}.ts`, hunk(1, `+${"x".repeat(5_000)}${at}`))));
  const prompt = storyPrompt(long, [], "English");
  expect(prompt.length).toBeLessThan(200_000);
  expect(prompt).toContain("[60] @@ -1,0 +1,1 @@ +1 -0, too long to show here");
});

test("every hunk ends up in one place, whatever the agent answered", () => {
  const story = readStory(answer([chapter("First", [1, 3, 99, "2"]), chapter("Again", [3, 1]), chapter("", [2]), null]), loud)!;
  expect(story.chapters.map((item) => item.title)).toEqual(["First"]);
  const told = tell(story, all);
  expect(told.chapters[0]!.pieces).toEqual([all[0], all[2]]);
  expect(told.untold).toEqual([all[1]]);
  expect(told.quiet).toEqual([all[3]]);
});

test("an answer that is no story is refused", () => {
  for (const bad of ["Sure, done.", "{", "null {}", answer([]), answer([chapter("A", [])]), answer([chapter("A", [7])]), answer([chapter("A", [1])], { title: "" }), answer([], { chapters: "x" })]) expect(readStory(bad, loud)).toBeNull();
  expect(readStory(answer([chapter("A", [1])], { before: [] }), loud)!.after).toEqual([]);
});

test("a hunk that moved stays in its chapter and stays read; one that changed is not told and not read", () => {
  const story = readStory(answer([chapter("A", [1, 2]), chapter("B", [3])]), loud)!;
  const read = new Set(all.map((piece) => piece.key));
  const now = piecesOf([file("src/a.ts", hunk(11, "-one", "+two"), hunk(50, "+fifty")), file("src/b.ts", hunk(7, " x", "+five"))]);
  const told = tell(story, now);
  expect(told.chapters.map((item) => item.pieces.length)).toEqual([1, 1]);
  expect(told.untold.map((piece) => piece.hunk)).toEqual([hunk(50, "+fifty")]);
  expect(told.chapters.every((item) => isRead(item.pieces, read))).toBe(true);
  expect(isRead(told.untold, read)).toBe(false);
  expect([told.changed, told.chapters.map((item) => item.changed)], "the first chapter lost a hunk").toEqual([true, [true, false]]);
  expect(tell(story, all)).toMatchObject({ changed: false });
  expect(tell(story, all.slice(0, 2)), "a chapter is gone").toMatchObject({ changed: true, chapters: [{ changed: false }] });
  expect(tell(story, []).chapters).toEqual([]);
  expect(tell(null, all).untold).toHaveLength(3);
});

test("a story is old when hunks came, went or changed, not when they moved", () => {
  const known = loud.map((piece) => piece.key);
  expect(isOld(known, piecesOf([file("src/a.ts", hunk(9, "-one", "+two"), hunk(60, "+forty")), file("src/b.ts", hunk(5, " x", "+five"))]))).toBe(false);
  expect([isOld(known, loud.slice(1)), isOld(known, all), isOld(known, [all[3]!, ...loud.slice(1)])]).toEqual([true, true, true]);
});

test("tests, lock files and generated code may be skimmed, code with such words in its name may not", () => {
  for (const path of ["tests/unit/test_x.py", "src/a.test.tsx", "app/package-lock.json", "uv.lock", "dist/x.js", "a/__snapshots__/b.snap", "api_pb2.py"]) expect(isQuiet(path), path).toBe(true);
  for (const path of ["src/latest.ts", "src/contest/a.ts", "src/testing.ts", "src/lock.ts", "src/builder/a.ts"]) expect(isQuiet(path), path).toBe(false);
});

test("the story is the pull request's text, and pings nobody there", () => {
  const story = readStory(answer([chapter("Ask @alia", [1]), { ...chapter("Two", [2]), text: "a\nb <img>" }]), loud)!;
  expect(storyText(story)).toBe("Refunds from the order\n\nIt was by hand.\n\n1. **Ask @\u200balia.** Why Ask @\u200balia.\n2. **Two.** a b &lt;img>");
});
