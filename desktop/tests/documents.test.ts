import assert from "node:assert/strict";
import { test } from "node:test";
import { binaryPath, isLookedAt, outsidePath } from "../electron/documents.ts";

test("only files that are looked at open in another program", () => {
  for (const path of ["/d/report.pdf", "/d/Фото 1.PNG", "/d/plan.docx"]) assert.equal(isLookedAt(path), true, path);
  for (const path of ["/d/run.command", "/d/app.dmg", "/d/a.pkg", "/d/x.sh", "/d/x.exe", "/d/x.docm", "/d/x.zip", "/d/report.pdf.scpt", "/d/tool"]) assert.equal(isLookedAt(path), false, path);
});

test("only a file the daemon found and may show is opened", () => {
  const refused = (error: object) => ({ status: 400, body: { error } });
  assert.equal(binaryPath(refused({ code: "binary", path: "/d/report.pdf" })), "/d/report.pdf");
  assert.equal(binaryPath(refused({ code: "binary", path: "report.pdf" })), null);
  assert.equal(binaryPath(refused({ code: "protected", path: "/d/key.pdf" })), null);
  assert.equal(binaryPath({ body: undefined }), null);
  assert.equal(outsidePath({ status: 200, body: { path: "/d/notes.md" } }), "/d/notes.md");
  assert.equal(outsidePath({ status: 200, body: { path: "notes.md" } }), null);
  assert.equal(outsidePath({ status: 403, body: { error: { code: "protected" } } }), null);
});
