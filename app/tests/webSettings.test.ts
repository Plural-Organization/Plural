import assert from "node:assert/strict";
import { test } from "vitest";
import { adoptWebSettings } from "../src/shell/webSettings";

function memory(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

test("a returning person of the old web keeps their panels and sees no first run", () => {
  const store = memory({ "plural.rail.width": "300", "plural.rail.tucked": "1", "plural.side.width": "320", "plural.toured": "done" });
  adoptWebSettings(store);
  assert.equal(store.data.get("plural.desktop.sidebar"), "300");
  assert.equal(store.data.get("plural.desktop.sidebar.hidden"), "1");
  assert.equal(store.data.get("plural.desktop.details.width"), "320");
  assert.equal(store.data.get("plural.desktop.onboarded"), "1");
  assert.equal(store.data.get("plural.desktop.intro"), "1");
  assert.equal(store.data.get("plural.rail.width"), "300");
});

test("a newcomer is still shown the first run, and a half-done setup is not skipped", () => {
  for (const initial of [{}, { "plural.setup": "computer" }]) {
    const store = memory(initial);
    adoptWebSettings(store);
    assert.equal(store.data.get("plural.desktop.onboarded"), undefined);
    assert.equal(store.data.get("plural.desktop.intro"), undefined);
  }
});

test("it moves once: asking for the first run again stays asked", () => {
  const store = memory({ "plural.setup": "done", "plural.desktop.sidebar": "250", "plural.rail.width": "300" });
  adoptWebSettings(store);
  assert.equal(store.data.get("plural.desktop.sidebar"), "250");
  store.data.delete("plural.desktop.onboarded");
  adoptWebSettings(store);
  assert.equal(store.data.get("plural.desktop.onboarded"), undefined);
});
