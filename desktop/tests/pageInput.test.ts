// How the agent names a site and a key in the built-in browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { askedAgain, keyPress, siteOf } from "../electron/pageInput.ts";

test("a page of this computer is named by its port, another by its origin", () => {
  assert.equal(siteOf("http://127.0.0.1:5173/a?b"), "localhost:5173");
  assert.equal(siteOf("http://localhost/"), "localhost:80");
  assert.equal(siteOf("https://localhost/"), "localhost:443");
  assert.equal(siteOf("https://a.com/x"), "https://a.com");
  assert.equal(siteOf("http://localhost.a.com/"), "http://localhost.a.com");
});

test("what is not a web page has no name, so nothing is allowed there", () => {
  for (const address of ["file:///etc/passwd", "javascript:alert(1)", "about:blank", "data:text/html,a", "", "chrome://settings"]) assert.equal(siteOf(address), null, address);
});

test("a key is taken by its name, a letter or with others held", () => {
  assert.deepEqual(keyPress("Enter"), { key: "Enter", code: "Enter", native: "Enter", modifiers: [], text: "\r" });
  assert.deepEqual(keyPress("arrowdown"), { key: "ArrowDown", code: "ArrowDown", native: "Down", modifiers: [] });
  assert.deepEqual(keyPress("Ctrl+a"), { key: "a", code: "KeyA", native: "a", text: "a", modifiers: ["control"] });
  assert.equal(keyPress("Shift+a")?.key, "A");
  assert.equal(keyPress("+")?.key, "+");
  assert.equal(keyPress("Hyper+a"), null);
  assert.equal(keyPress("hello"), null);
});

test("a file whose server says nothing of keeping it is asked for again", () => {
  assert.deepEqual(askedAgain({ "Last-Modified": ["x"] }), { "Last-Modified": ["x"], "Cache-Control": ["no-cache"] });
  assert.deepEqual(askedAgain({ "cache-control": ["max-age=60"] }), { "cache-control": ["max-age=60"] });
  assert.deepEqual(askedAgain({ Expires: ["0"] }), { Expires: ["0"] });
});
