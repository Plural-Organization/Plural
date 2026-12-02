// What the composer lets through to the agent: the host's rules, as @plural/client states them.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ATTACH_LIMITS, PART_BYTES, attachCommands, attachKind, attachProblem, isSecretName } from "../../client/src/attach.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

test("small text files of any name go as text, an empty one too", () => {
  for (const [name, body] of [["notes.txt", "PELICAN-41"], ["readme.md", "# hi"], ["data.json", "{}"], ["table.csv", "a,b"], ["main.ts", "export {}"], ["tool.py", "x = 1"], ["conf.yaml", "a: 1"], ["Makefile", "all:\n\techo"], [".env.example", "KEY=changeme"], ["config.json", '{"port": 1}'], ["empty.txt", ""]] as const) {
    assert.equal(attachProblem(name, bytes(body)), null, name);
    assert.equal(attachKind(bytes(body)), "text", name);
  }
});

test("images and PDFs are told by their bytes", () => {
  assert.equal(attachKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image");
  assert.equal(attachKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image");
  assert.equal(attachKind(bytes("GIF89a....")), "image");
  assert.equal(attachKind(new Uint8Array([...bytes("RIFF"), 0, 0, 0, 0, ...bytes("WEBPVP8L")])), "image");
  assert.equal(attachKind(bytes("%PDF-1.4\n%âã")), "document");
});

test("secrets and unreadable binaries are refused with the reason", () => {
  assert.ok(isSecretName(".env") && isSecretName(".env.local") && isSecretName("id_rsa"));
  assert.ok(!isSecretName(".env.example") && !isSecretName("config.json"));
  assert.deepEqual(attachProblem("a.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])), { reason: "unsupported" });
  assert.deepEqual(attachProblem("huge.pdf", new Uint8Array(ATTACH_LIMITS.document + 1).fill(0x25).fill(0x2d, 4, 5).fill(0x50, 1, 2).fill(0x44, 2, 3).fill(0x46, 3, 4)), { reason: "too_big", kind: "document", limit: ATTACH_LIMITS.document });
});

test("a 10 MB file goes up in parts that each fit a 4 MB frame", () => {
  const commands = attachCommands("big.pdf", new Uint8Array(10_000_000), "a".repeat(64));
  assert.equal(commands.length, Math.ceil(10_000_000 / PART_BYTES));
  assert.ok(commands.every((command, index) => command.part === index && command.parts === commands.length && command.content_b64.length < 3_000_000));
});
