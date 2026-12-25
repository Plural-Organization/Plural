// What the app remembers of the rooms it started, to end them when it quits.
// Run with `npm test` (Node runs the TypeScript directly).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FetchedWork, roomChange, StartedHere, type Reply } from "../electron/rooms.ts";

const created = (room: string): Reply => ({ status: 201, body: { room } });

test("a room the app starts is its own, and counts as new", () => {
  const here = new StartedHere();
  assert.deepEqual(here.observe({ method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: null } }, created("r_1")), { resumed: false, local: false });
  assert.deepEqual(here.ids(), ["r_1"]);
  assert.equal(here.has("r_1"), true);
});

test("a room that stays on this computer is counted as that", () => {
  const here = new StartedHere();
  assert.deepEqual(here.observe({ method: "POST", path: "/v1/rooms", body: { folder: "f_1", local: true } }, created("r_2")), { resumed: false, local: true });
});

test("a saved session the app continues is its own, and counts as resumed", () => {
  const here = new StartedHere();
  assert.deepEqual(here.observe({ method: "POST", path: "/v1/sessions/r_3/resume" }, created("r_3")), { resumed: true, local: false });
  assert.equal(here.has("r_3"), true);
});

test("a room that already ran, answered with 200, is not the app's to end", () => {
  const here = new StartedHere();
  assert.equal(here.observe({ method: "POST", path: "/v1/sessions/r_4/resume" }, { status: 200, body: { room: "r_4" } }), null);
  assert.deepEqual(here.ids(), []);
});

test("a room taken over is its own", () => {
  const here = new StartedHere();
  here.observe({ method: "POST", path: "/v1/rooms/takeover", body: { folder: "f", link: "l" } }, created("r_5"));
  assert.deepEqual(here.ids(), ["r_5"]);
});

test("the session of a task taken here is its own, so its changes can be read and sent for review", () => {
  const here = new StartedHere();
  const taken = { method: "POST", path: "/v1/tasks/tsk_1/take", body: { folder: "f", text_version: 1 } };
  assert.deepEqual(here.observe(taken, created("r_t")), { resumed: false, local: false });
  assert.equal(here.has("r_t"), true);
  assert.deepEqual(roomChange(taken, created("r_t")), { kind: "started", room: "r_t" });
  assert.equal(new StartedHere().observe(taken, { status: 409, body: { error: { code: "taken" } } }), null);
});

test("a start that failed, and calls that start nothing, are not noted", () => {
  const here = new StartedHere();
  assert.equal(here.observe({ method: "POST", path: "/v1/rooms" }, { status: 409, body: { error: { code: "too_many_rooms" } } }), null);
  assert.equal(here.observe({ method: "GET", path: "/v1/rooms" }, { status: 200, body: { rooms: [{ room: "r_6" }] } }), null);
  assert.equal(here.observe({ method: "PUT", path: "/v1/rooms/r_6/agent" }, { status: 200, body: { agent: "x" } }), null);
  assert.equal(here.observe({ method: 5, path: null }, created("r_7")), null);
  assert.deepEqual(here.ids(), []);
});

test("a room stopped, or deleted with its session, is no longer remembered", () => {
  const here = new StartedHere();
  here.observe({ method: "POST", path: "/v1/rooms" }, created("r_8"));
  here.observe({ method: "POST", path: "/v1/rooms" }, created("r_9"));
  here.observe({ method: "DELETE", path: "/v1/rooms/r_8" }, { status: 204, body: undefined });
  here.observe({ method: "DELETE", path: "/v1/sessions/r_9" }, { status: 204, body: undefined });
  assert.deepEqual(here.ids(), []);
  // A refusal changes nothing.
  here.observe({ method: "POST", path: "/v1/rooms" }, created("r_10"));
  here.observe({ method: "DELETE", path: "/v1/rooms/r_10" }, { status: 404, body: { error: { code: "no_room" } } });
  assert.deepEqual(here.ids(), ["r_10"]);
});

test("quitting ends every room the app started, and a room that ended already is no failure", async () => {
  const here = new StartedHere();
  for (const room of ["r_a", "r_b b", "r_c"]) here.observe({ method: "POST", path: "/v1/rooms" }, created(room));
  const sent: string[] = [];
  await here.stopAll(async (asked) => {
    sent.push(`${asked.method} ${asked.path}`);
    if (asked.path.endsWith("r_c")) throw new Error("gone");
    return { status: asked.path.endsWith("r_a") ? 204 : 404, body: undefined };
  });
  assert.deepEqual(sent.sort(), ["DELETE /v1/rooms/r_a", "DELETE /v1/rooms/r_b%20b", "DELETE /v1/rooms/r_c"]);
  assert.deepEqual(here.ids(), []);
});

test("only work the daemon fetched is read, in the clone it named", () => {
  const work = new FetchedWork();
  const reply: Reply = { status: 200, body: { path: "/w/shop", base: "b1", head: "h1" } };
  work.observe({ method: "POST", path: "/v1/tasks/tsk_1/take" }, reply);
  work.observe({ method: "POST", path: "/v1/tasks/tsk_1/change" }, { ...reply, status: 409 });
  assert.throws(() => work.folder("b1", "h1"), /not fetched/);
  work.observe({ method: "POST", path: "/v1/tasks/tsk_1/change" }, reply);
  assert.equal(work.folder("b1", "h1"), "/w/shop");
  assert.throws(() => work.folder("b1", "h2"), /not fetched/);
});
