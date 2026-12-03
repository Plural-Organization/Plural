// A prompt's versions: the session it was sent in and the forks cut before it.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorOf, idTime, versionsOf, type VersionSession } from "../src/lib/versions.ts";

// A ULID for a given time, as the engine makes them (the time in its first ten characters).
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function idAt(prefix: string, ms: number): string {
  let time = "";
  for (let rest = ms, index = 0; index < 10; index += 1, rest = Math.floor(rest / 32)) time = CROCKFORD[rest % 32] + time;
  return `${prefix}${time}${"0".repeat(16)}`;
}

const session = (room: string, createdAt: string, extra: Partial<VersionSession> = {}): VersionSession => ({ room, parent: null, before: null, anchor: null, createdAt, branch: false, ...extra });

test("an id's time is read from its ULID", () => {
  assert.equal(idTime(idAt("p_", 1_700_000_000_000)), 1_700_000_000_000);
  assert.equal(idTime("not an id"), null);
});

test("a fork's own prompt is the first one sent after it was made", () => {
  const made = "2026-12-01T10:00:00.000Z";
  const at = Date.parse(made);
  const copied = [idAt("p_", at - 60_000), idAt("p_", at - 30_000)];
  const fresh = idAt("p_", at + 5_000);
  assert.equal(anchorOf([...copied, fresh, idAt("p_", at + 9_000)], made), fresh);
  assert.equal(anchorOf(copied, made), null);
});

test("edits of one prompt list as its versions, the original first", () => {
  const sessions = [
    session("r_A", "2026-12-01T09:00:00Z"),
    session("r_C", "2026-12-01T11:00:00Z", { parent: "r_A", before: "p_1", anchor: "p_c" }),
    session("r_B", "2026-12-01T10:00:00Z", { parent: "r_A", before: "p_1", anchor: "p_b" }),
    // A fork cut elsewhere, and a plain branch at the same prompt, are not versions of it.
    session("r_D", "2026-12-01T12:00:00Z", { parent: "r_A", before: "p_2", anchor: "p_d" }),
    session("r_E", "2026-12-01T12:30:00Z", { parent: "r_A", before: "p_1", branch: true }),
  ];
  const expected = [
    { room: "r_A", promptId: "p_1" },
    { room: "r_B", promptId: "p_b" },
    { room: "r_C", promptId: "p_c" },
  ];
  assert.deepEqual(versionsOf("r_A", "p_1", sessions), expected);
  assert.deepEqual(versionsOf("r_C", "p_c", sessions), expected);
  assert.deepEqual(versionsOf("r_A", "p_3", sessions), [{ room: "r_A", promptId: "p_3" }]);
});

test("an edit of an edit is one more version of the same prompt", () => {
  const sessions = [
    session("r_A", "2026-12-01T09:00:00Z"),
    session("r_B", "2026-12-01T10:00:00Z", { parent: "r_A", before: "p_1", anchor: "p_b" }),
    session("r_C", "2026-12-01T11:00:00Z", { parent: "r_B", before: "p_b", anchor: "p_c" }),
  ];
  assert.deepEqual(
    versionsOf("r_C", "p_c", sessions).map((version) => version.room),
    ["r_A", "r_B", "r_C"],
  );
  // A fork whose own prompt is not known yet still counts, without a prompt to land on.
  const fresh = [...sessions, session("r_F", "2026-12-01T12:00:00Z", { parent: "r_A", before: "p_1" })];
  assert.deepEqual(versionsOf("r_A", "p_1", fresh).at(-1), { room: "r_F", promptId: null });
});
