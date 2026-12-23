import { DaemonError, type SessionFile } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { indentOf, leading, shiftLines } from "~/lib/indent";
import { beginEdit, changeEdit, editOf, endEdit, forgetEdits, isConflict, isUnsaved, saveEdit, unsavedFiles } from "~/state/fileEdits";

vi.mock("~/platform", () => ({ daemon: () => null }));

const stored = new Map<string, string>();
const storage = { get length() { return stored.size; }, key: (at: number) => [...stored.keys()][at] ?? null, getItem: (name: string) => stored.get(name) ?? null, setItem: (name: string, value: string) => void stored.set(name, value), removeItem: (name: string) => void stored.delete(name) };
vi.stubGlobal("localStorage", storage);
beforeEach(() => stored.clear());
/** The module as the page finds it after a reload: nothing in memory, the storage as it was. */
const reloaded = async () => {
  vi.resetModules();
  return import("~/state/fileEdits");
};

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

test("what was typed is there after a reload, and the file changed meanwhile is still not written over", async () => {
  beginEdit("r5", file("one\r\ntwo\r\n"));
  changeEdit("r5", "a.go", "one\nmine\n");
  const page = await reloaded();
  expect(page.unsavedFiles("r5")).toEqual([{ path: "a.go", text: "one\nmine\n" }]);
  expect(page.unsavedFiles("r6")).toEqual([]);
  expect(page.beginEdit("r5", file("theirs\r\n", "v2"))).toBe(true);
  expect(page.isUnsaved(page.editOf("r5", "a.go")!)).toBe(true);
  const files = disk(async () => ({ version: "v3" }));
  await page.saveEdit("r5", "a.go", false, files);
  expect(files.saveSessionFile).toHaveBeenCalledWith("r5", { path: "a.go", text: "one\r\nmine\r\n", version: "v1" });
  expect(stored.size).toBe(0);
});

test("nothing is kept of a change that was thrown away or whose session is gone", async () => {
  for (const room of ["r7", "r8", "r80"]) {
    beginEdit(room, file("one\n"));
    expect([...stored.keys()].join()).not.toContain(`${room}\n`);
    changeEdit(room, "a.go", "mine\n");
  }
  endEdit("r7", "a.go");
  forgetEdits("r8");
  const page = await reloaded();
  expect(["r7", "r8", "r80"].map((room) => page.unsavedFiles(room).length)).toEqual([0, 0, 1]);
  forgetEdits("r80");
});

test("with the storage full or blocked the change lasts as long as the window, and big ones make way for the last", () => {
  vi.stubGlobal("localStorage", { ...storage, setItem: () => { throw new Error("full"); } });
  beginEdit("r9", file("one\n"));
  changeEdit("r9", "a.go", "mine\n");
  expect(editOf("r9", "a.go")!.text).toBe("mine\n");
  endEdit("r9", "a.go");
  vi.stubGlobal("localStorage", storage);
  for (const room of ["big1", "big2", "big3"]) {
    beginEdit(room, file("one\n"));
    changeEdit(room, "a.go", "x".repeat(900_000));
  }
  expect([...stored.keys()].map((name) => /big\d/.exec(name)![0])).toEqual(["big2", "big3"]);
  expect(editOf("big1", "a.go")!.text).toHaveLength(900_000);
  for (const room of ["big1", "big2", "big3"]) endEdit(room, "a.go");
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
