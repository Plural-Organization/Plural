// What the wide diff draws: rows of one or two columns, hidden lines opened, words that changed, colours.
import { expect, test } from "vitest";
import { changedWords, fileLines, pairsOf, parseDiff, piecesOf, rowsOf, sidesOf, withConflicts, type DiffLine, type Opened, type Row } from "../src/lib/diff.ts";
import { highlight, languageOf } from "../src/lib/highlight.ts";

const DIFF = `diff --git a/a.go b/a.go
--- a/a.go
+++ b/a.go
@@ -4,5 +4,6 @@ func A() {
 four
-five
-six
+FIVE
 seven

@@ -20,2 +20,3 @@
 twenty
+new
 last
`.replace("@@ -4,5 +4,6 @@", "@@ -4,5 +4,4 @@").replace("@@ -20,2 +20,3 @@", "@@ -20,2 +19,3 @@").replace("seven\n\n", "seven\n \n");
const BEFORE = Array.from({ length: 24 }, (_, index) => ({ 3: "four", 4: "five", 5: "six", 6: "seven", 7: "", 19: "twenty", 20: "last" })[index] ?? `l${index + 1}`);
const AFTER = [...BEFORE.slice(0, 4), "FIVE", ...BEFORE.slice(6, 20), "new", ...BEFORE.slice(20)];
const AFTER_TEXT = `${AFTER.join("\n")}\n`;

const show = (rows: Row[]) =>
  rows.map((row) => (row.kind === "bar" ? `~${row.hidden}${row.hunk === null ? "" : `#${row.hunk}`}` : row.cells.map((cell) => (cell === null ? "." : `${cell.old ?? ""}:${cell.new ?? ""} ${cell.text}`)).join(" | ")));

test("one column: removed, then added, with the hidden lines counted between hunks", () => {
  const diff = parseDiff(DIFF);
  expect(show(rowsOf(diff, AFTER, new Map(), false))).toEqual(["~3#0", "4:4 four", "5: five", "6: six", ":5 FIVE", "7:6 seven", "8:7 ", "~11#1", "20:19 twenty", ":20 new", "21:21 last", "~3"]);
  expect([diff.added, diff.removed]).toEqual([2, 2]);
});

test("two columns put what replaced a line beside it", () => {
  expect(show(rowsOf(parseDiff(DIFF), null, new Map(), true))).toEqual(["~3#0", "4:4 four | 4:4 four", "5: five | :5 FIVE", "6: six | .", "7:6 seven | 7:6 seven", "8:7  | 8:7 ", "~11#1", "20:19 twenty | 20:19 twenty", ". | :20 new", "21:21 last | 21:21 last"]);
});

test("hidden lines open from either end, with the numbers of both sides, and never overlap", () => {
  const diff = parseDiff(DIFF);
  const opened = (entries: [number, Opened][]) => show(rowsOf(diff, AFTER, new Map(entries), false));
  expect(opened([[20, { above: 1, below: 2 }]]).slice(6, 12)).toEqual(["8:7 ", "9:8 l9", "~8#1", "18:17 l18", "19:18 l19", "20:19 twenty"]);
  const all = opened([[4, { above: 0, below: 99 }], [20, { above: 8, below: 99 }], [Infinity, { above: 99, below: 0 }]]);
  // Every line once; the bars that stay only head a hunk.
  expect(all.filter((row) => row.startsWith("~"))).toEqual(["~0#0", "~0#1"]);
  expect(all.filter((row) => /^\d*:\d/.test(row)).map((row) => row.replace(/^\S+ /, ""))).toEqual(AFTER);
});

test("the file is used only when it is the one the diff was made from", () => {
  const diff = parseDiff(DIFF);
  expect(fileLines(diff, AFTER_TEXT)).toEqual(AFTER);
  expect(fileLines(diff, AFTER_TEXT.replaceAll("\n", "\r\n"))).toEqual(AFTER);
  expect(fileLines(diff, AFTER_TEXT.replace("FIVE", "5"))).toBeNull();
  expect(fileLines(diff, null)).toBeNull();
});

test("both sides come back whole from the file and the diff", () => {
  const diff = parseDiff(DIFF);
  const { old, new: after } = sidesOf(diff, AFTER);
  expect(old).toEqual(BEFORE.map((text, index) => [index + 1, text]));
  expect(after).toEqual(AFTER.map((text, index) => [index + 1, text]));
  expect(sidesOf(diff, null).old.map(([at]) => at)).toEqual([4, 5, 6, 7, 8, 20, 21]);
});

test("a hunk that only adds to an empty place is numbered from its first line", () => {
  expect(show(rowsOf(parseDiff("--- /dev/null\n+++ b/a\n@@ -0,0 +1,2 @@\n+a\n+b\n"), ["a", "b"], new Map(), false))).toEqual(["~0#0", ":1 a", ":2 b"]);
  expect(show(rowsOf(parseDiff("--- a/a\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n"), null, new Map(), false))).toEqual(["~0#0", "1: a", "2: b"]);
});

test("a removed line is paired with the one that took its place, in its own block only", () => {
  const lines = parseDiff("@@ -1,4 +1,4 @@\n-a\n-b\n+A\n same\n-c\n+C\n+D\n");
  const names = [...pairsOf(lines)].map(([from, to]: [DiffLine, DiffLine]) => from.text + to.text);
  expect(names).toEqual(["Aa", "aA", "Cc", "cC"]);
});

test("only the words that changed are marked, and not in lines that have little in common", () => {
  const marked = (before: string, after: string) => {
    const found = changedWords(before, after);
    return found && [found[0].map(([from, to]) => before.slice(from, to)), found[1].map(([from, to]) => after.slice(from, to))];
  };
  expect(marked("return a + b", "return a + b + 1")).toEqual([[], [" + 1"]]);
  expect(marked("compute(ctx, 1)", "computeAll(ctx, 1)")).toEqual([["compute"], ["computeAll"]]);
  expect(marked("const имя = один()", "const имя = два()")).toEqual([["один"], ["два"]]);
  expect(marked("import fmt", "}")).toBeNull();
  expect(marked("", "x")).toBeNull();
  // A line too long to compare word by word is still compared by its ends.
  const long = Array.from({ length: 600 }, (_, index) => `w${index}`).join(" ");
  expect(marked(`${long} a`, `${long} b`)).toEqual([["a"], ["b"]]);
});

test("a line is cut where its colour or its change starts, and loses no text", () => {
  expect(piecesOf("abcdef", [{ length: 2, color: "k" }, { length: 3, color: null }], [[1, 3]])).toEqual([
    { text: "a", color: "k", changed: false },
    { text: "b", color: "k", changed: true },
    { text: "c", color: null, changed: true },
    { text: "de", color: null, changed: false },
    { text: "f", color: null, changed: false },
  ]);
});

test("colours follow a comment over its lines, and cover each line exactly", () => {
  const lines = ["/* a <b>", " c & d */", "", `func A() string { return "x<y" }`];
  const colors = highlight(lines, languageOf("x/a.go")!);
  expect(colors.slice(0, 3)).toEqual([[{ length: 8, color: "comment" }], [{ length: 9, color: "comment" }], []]);
  expect(colors.map((tokens) => tokens.reduce((sum, token) => sum + token.length, 0))).toEqual(lines.map((line) => line.length));
  expect(piecesOf(lines[3]!, colors[3]!, []).find((piece) => piece.color === "string")?.text).toBe(`"x<y"`);
});

test("a language is told by the file's name", () => {
  expect(["a.ts", "a.tsx", "go.mod", "api.proto", "Dockerfile", "Makefile", "a.yml", "LICENSE", "a.unknown"].map(languageOf)).toEqual(["ts", "tsx", "go", "protobuf", "dockerfile", "makefile", "yml", null, null]);
});

test("a conflict gets a row above its first marker, in one column and in two", () => {
  const text = "@@ -1,3 +1,7 @@\n a\n+<<<<<<< HEAD\n b\n+=======\n+c\n+>>>>>>> side\n d\n";
  const diff = parseDiff(text);
  for (const split of [false, true]) {
    const rows = withConflicts(rowsOf(diff, null, new Map(), split), [2]);
    const at = rows.findIndex((row) => row.kind === "conflict");
    const next = rows[at + 1]!;
    expect(next.kind === "line" && next.cells.at(-1)?.text).toBe("<<<<<<< HEAD");
    expect(rows.filter((row) => row.kind === "conflict")).toHaveLength(1);
  }
});
