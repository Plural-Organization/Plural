// What the page tells a host about itself.
import assert from "node:assert/strict";
import { test } from "vitest";
import { clientFor } from "../src/lib/client-info.ts";

test("the desktop app introduces itself as desktop", () => {
  assert.deepEqual(clientFor("desktop", "1.2.3"), { kind: "desktop", version: "1.2.3" });
});

test("the browser build introduces itself as web, as the web client does", () => {
  assert.deepEqual(clientFor("browser", "1.2.3"), { kind: "web", version: "1.2.3" });
});
