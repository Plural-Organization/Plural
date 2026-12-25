// The usage-data allowlist: only listed events, only listed properties, only allowed values.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { test } from "node:test";
import { covered, FROM_PAGE, modelFamily, providerKey, validate } from "../../app/src/lib/analytics-schema.ts";

test("a listed event with its properties passes", () => {
  assert.deepEqual(validate("prompt_sent", { role: "host", people: 3 }), { name: "prompt_sent", properties: { role: "host", people: 3 } });
  assert.deepEqual(validate("agent_replied", {}), { name: "agent_replied", properties: {} });
  assert.deepEqual(validate("app_first_run", { version: "0.2.30", platform: "desktop", os: "darwin", arch: "arm64" })?.properties, { version: "0.2.30", platform: "desktop", os: "darwin", arch: "arm64" });
  assert.equal(validate("app_first_run", { version: "0.2.30", platform: "browser", heard_from: "hacker_news" })?.properties["heard_from"], "hacker_news");
  assert.deepEqual(validate("room_joined", { role: "participant", via: "link" })?.properties, { role: "participant", via: "link" });
  assert.deepEqual(validate("computer_linked", { approved: true })?.properties, { approved: true });
  assert.deepEqual(validate("sign_in_started", {})?.properties, {});
  assert.deepEqual(validate("guest_prompted", { people: 2 })?.properties, { people: 2 });
  assert.deepEqual(validate("app_opened", { version: "0.4.6", entry: "direct", utm_source: "x", utm_campaign: "launch-week" })?.properties, { version: "0.4.6", entry: "direct", utm_source: "x", utm_campaign: "launch-week" });
});

test("unknown events and extra properties are dropped", () => {
  assert.equal(validate("page_viewed", {}), null);
  assert.equal(validate("__proto__", {}), null);
  assert.equal(validate("prompt_sent", { role: "host", people: 3, text: "fix the bug in src/app.ts" }), null);
  assert.equal(validate("agent_replied", { text: "done" }), null);
  assert.equal(validate("invite_created", { role: "participant", link: "https://plrl.host/r/r_X#token" }), null);
});

test("values outside what a property allows are dropped", () => {
  assert.equal(validate("prompt_sent", { role: "admin", people: 3 }), null);
  assert.equal(validate("prompt_sent", { role: "host", people: -1 }), null);
  assert.equal(validate("prompt_sent", { role: "host", people: 1.5 }), null);
  assert.equal(validate("prompt_sent", { role: "host" }), null);
  assert.equal(validate("session_started", { share: "relay", resumed: "yes" }), null);
  assert.equal(validate("settings_changed", { setting: "/Users/me/secret" }), null);
  assert.equal(validate("settings_changed", { setting: "dark mode on" }), null);
  assert.equal(validate("app_first_run", { version: "0.2.30", platform: "desktop", os: "darwin", arch: "arm64", heard_from: "my blog" }), null);
  assert.equal(validate("voice_used", { engine: "macos" }), null);
  assert.equal(validate("app_opened", { version: "0.4.6", entry: "direct", utm_source: "https://evil.example/?token=1" }), null);
});

test("the page cannot send what only the main process sees", () => {
  for (const name of ["app_first_run", "app_opened", "session_started", "agent_configured", "voice_used", "git_used"] as const) {
    assert.equal(FROM_PAGE.has(name), false, name);
  }
});

test("models are reduced to a family, providers to a preset id", () => {
  assert.equal(modelFamily("claude-opus-5-5"), "claude");
  assert.equal(modelFamily("gpt-5.1-codex"), "gpt");
  assert.equal(modelFamily("/Users/me/models/my-finetune.gguf"), "other");
  assert.equal(modelFamily(null), "default");
  assert.equal(providerKey("claude_code"), "claude_code");
  assert.equal(providerKey("My Ollama on 10.0.0.2"), "other");
});

test("a yes to the first notice does not cover what was added later", () => {
  assert.equal(covered("prompt_sent", 1), true);
  assert.equal(covered("team_action", 1), true);
  assert.equal(covered("agent_run_ended", 1), false);
  assert.equal(covered("app_problem", 1), false);
  assert.equal(covered("agent_run_ended", 2), true);
});
