import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installedEditors, openInEditor } from "../electron/editors.ts";

const mac = process.platform === "darwin";

test("an editor that is not on the list is never started", async () => {
  const folder = mkdtempSync(join(tmpdir(), "plural-editors-"));
  assert.notEqual(await openInEditor("/bin/sh", folder), "");
  assert.notEqual(await openInEditor("no-such-editor", folder), "");
});

test("only an existing folder opens, and only a file inside it", { skip: !mac || installedEditors().length === 0 }, async () => {
  const editor = installedEditors()[0]!.id;
  const folder = mkdtempSync(join(tmpdir(), "plural-editors-"));
  const outside = mkdtempSync(join(tmpdir(), "plural-outside-"));
  writeFileSync(join(outside, "secret.txt"), "x");
  mkdirSync(join(folder, "src"));
  symlinkSync(join(outside, "secret.txt"), join(folder, "src", "link.txt"));
  assert.equal(await openInEditor(editor, "relative/folder"), "not a folder");
  assert.equal(await openInEditor(editor, join(folder, "missing")), "not a folder");
  assert.equal(await openInEditor(editor, folder, "../outside.txt"), "the folder has no such file");
  assert.equal(await openInEditor(editor, folder, join(outside, "secret.txt")), "the folder has no such file");
  // A link that leaves the folder is followed before it is judged.
  assert.equal(await openInEditor(editor, folder, "src/link.txt"), "the folder has no such file");
});
