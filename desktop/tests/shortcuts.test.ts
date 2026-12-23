import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SHORTCUTS } from "../../app/src/lib/shortcuts.ts";
import { accelerators, savedKeys, saveKeys } from "../electron/shortcuts.ts";

test("the page's keys become Electron's, and what is no shortcut falls back", () => {
  assert.deepEqual(accelerators({ "quick-prompt": "Ctrl+Alt+Shift+P", "new-session": "", "join-session": "Mod+]", mission: "rm -rf" }), {
    "quick-prompt": "Ctrl+Alt+Shift+P",
    "new-session": null,
    "join-session": "CmdOrCtrl+]",
    mission: "CmdOrCtrl+Shift+M",
  });
});

test("with nothing chosen they are the ones the page comes with", () => {
  const page = Object.fromEntries(Object.entries(SHORTCUTS).map(([action, { keys }]) => [action, keys]));
  assert.deepEqual(accelerators(null), accelerators(page));
});

test("the choice outlives the app, and an unreadable file is no choice", () => {
  const file = join(mkdtempSync(join(tmpdir(), "plural-keys-")), "shortcuts.json");
  assert.equal(savedKeys(file), null);
  saveKeys(file, { mission: "F6" });
  assert.equal(accelerators(savedKeys(file)).mission, "F6");
});
