import { DaemonError, type SessionFile } from "@plural/client";
import { expect, test, vi } from "vitest";
import { indentOf, leading, shiftLines } from "~/lib/indent";
import { beginEdit, changeEdit, editOf, endEdit, isConflict, isUnsaved, saveEdit } from "~/state/fileEdits";

vi.mock("~/platform", () => ({ daemon: () => null }));

const file = (text: string, version: string | null = "v1"): SessionFile => ({ path: "a.go", text, truncated: false, version });
const disk = (save: (file: { path: string; text: string; version: string }) => Promise<{ version: string }>, now = file("")) => ({
  sessionFile: vi.fn(async () => now),
  saveSessionFile: vi.fn(async (_: string, change: { path: string; text: string; version: string }) => save(change)),
});

test("a change is saved with the file's own line ends, and what is typed meanwhile stays unsaved", async () => {
  expect(beginEdit("r1", file("one\r\ntwo\r\n"))).toBe(true);
  changeEdit("r1", "a.go", "one\nTWO\n");
  let written = (_: { version: string }): void => undefined;
  const files = disk(() => new Promise((resolve) => (written = resolve)));
  const saving = saveEdit("r1", "a.go", false, files);
  expect(files.saveSessionFile).toHaveBeenCalledWith("r1", { path: "a.go", text: "one\r\nTWO\r\n", version: "v1" });
  changeEdit("r1", "a.go", "one\nTWO!\n");
  written({ version: "v2" });
  await saving;
  expect(editOf("r1", "a.go")).toMatchObject({ text: "one\nTWO!\n", saved: "one\nTWO\n", version: "v2", saving: false, problem: null });
  expect(isUnsaved(editOf("r1", "a.go")!)).toBe(true);
  endEdit("r1", "a.go");
  expect(editOf("r1", "a.go")).toBeNull();
});

test("a file someone else changed is replaced only when asked, and the change is kept until then", async () => {
  beginEdit("r2", file("mine\n"));
  changeEdit("r2", "a.go", "mine, changed\n");
  await saveEdit("r2", "a.go", false, disk(() => Promise.reject(new DaemonError(409, "file_changed", "changed"))));
  expect(isConflict(editOf("r2", "a.go")!)).toBe(true);
  // Opening the file again does not drop what was typed.
  expect(beginEdit("r2", file("theirs\n", "v5"))).toBe(true);
  expect(editOf("r2", "a.go")!.text).toBe("mine, changed\n");
  const files = disk(async () => ({ version: "v6" }), file("theirs\n", "v5"));
  await saveEdit("r2", "a.go", true, files);
  expect(files.saveSessionFile).toHaveBeenCalledWith("r2", { path: "a.go", text: "mine, changed\n", version: "v5" });
  expect(isUnsaved(editOf("r2", "a.go")!)).toBe(false);
});

test("a saved file opened again shows what the agent wrote to it since", () => {
  beginEdit("r4", file("one\n"));
  expect(beginEdit("r4", file("theirs\n", "v2"))).toBe(true);
  expect(editOf("r4", "a.go")).toMatchObject({ text: "theirs\n", saved: "theirs\n", version: "v2" });
  expect(beginEdit("r4", file("cut", null))).toBe(false);
  expect(editOf("r4", "a.go")).toBeNull();
});

test.each([
  ["cut or not UTF-8", file("x", null)],
  ["from an older engine", { path: "a.go", text: "x", truncated: false }],
  ["line ends of both kinds", file("a\r\nb\n")],
  ["bare carriage returns", file("a\rb")],
])("a file that would not come back whole is not changed: %s", (_, found) => {
  expect(beginEdit("r3", found)).toBe(false);
  expect(editOf("r3", "a.go")).toBeNull();
});

test("Tab and Enter follow the file's own indentation", () => {
  expect(indentOf("func a() {\n\treturn\n}")).toBe("\t");
  expect(indentOf("def a():\n    return")).toBe("    ");
  expect(indentOf("plain")).toBe("  ");
  expect(leading("a\n\t\tb", 6)).toBe("\t\t");
  expect(leading("a\n\t\tb", 3)).toBe("\t");
  const text = "a\nb\n\nc\n";
  // The selection ends at the start of `c`, which is not touched.
  expect(shiftLines(text, 0, 5, "\t", false)).toEqual({ from: 0, to: 4, insert: "\ta\n\tb\n" });
  expect(shiftLines("    a\n  b", 0, 9, "    ", true)).toEqual({ from: 0, to: 9, insert: "a\nb" });
  expect(shiftLines("a\n\tb", 4, 4, "\t", true)).toEqual({ from: 2, to: 4, insert: "b" });
});
