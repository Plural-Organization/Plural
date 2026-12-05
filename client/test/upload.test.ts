// A picture from the board or the preview goes to the host in parts when it is too big for one frame.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { PART_BYTES } from "../src/attach";
import type { Command } from "../src/protocol";
import type { Projection } from "../src/projection";
import { attachmentId, uploadFile, waitForAttachment } from "../src/upload";

/** A host that has the file once every part of it was sent. */
function host(bytes: Uint8Array) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sent: Command[] = [];
  const attachments: Record<string, { id: string; sha256: string; owner_id: string }> = {};
  const projection = { meId: "me", state: { attachments } } as unknown as Projection;
  const send = (command: Command) => {
    sent.push(command);
    if (command.type !== "file.attach") return;
    if (command.parts === undefined || command.part === command.parts - 1) attachments.a1 = { id: "a1", sha256, owner_id: "me" };
  };
  return { sent, projection, send };
}

test("a small picture goes in one command", async () => {
  const bytes = new Uint8Array(1000).fill(7);
  const { sent, projection, send } = host(bytes);
  assert.equal(await uploadFile(new Blob([bytes]), "small.png", projection, send), "a1");
  assert.equal(sent.length, 1);
});

test("a picture bigger than one frame goes in parts, in order", async () => {
  const bytes = new Uint8Array(PART_BYTES * 2 + 10).fill(7);
  const { sent, projection, send } = host(bytes);
  assert.equal(await uploadFile(new Blob([bytes]), "big.png", projection, send), "a1");
  assert.equal(sent.length, 3);
  assert.deepEqual(
    sent.map((command) => (command.type === "file.attach" ? [command.part, command.parts] : null)),
    [[0, 3], [1, 3], [2, 3]],
  );
});

test("a file is ready once the host names it, and the wait ends when it never does", async () => {
  const bytes = new Uint8Array(10).fill(1);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const attachments: Record<string, { id: string; sha256: string; owner_id: string }> = {};
  const projection = { meId: "me", state: { attachments } } as unknown as Projection;
  assert.equal(attachmentId(projection, hash), null);
  assert.equal(await waitForAttachment(projection, hash, 100), null);
  setTimeout(() => (attachments.a9 = { id: "a9", sha256: hash, owner_id: "me" }), 80);
  assert.equal(await waitForAttachment(projection, hash, 2000), "a9");
  // Someone else's file with the same bytes is not this person's.
  attachments.a9 = { id: "a9", sha256: hash, owner_id: "you" };
  assert.equal(attachmentId(projection, hash), null);
});
