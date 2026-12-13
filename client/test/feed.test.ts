import { expect, test } from "vitest";
import { absorb, ATTACHED_NOTICE, emptyFeed, Projection, withNotice, type Event } from "../src";

test("the same notice again in a row is one line with a count", () => {
  let feed = emptyFeed();
  for (let n = 0; n < 3; n += 1) feed = withNotice(feed, "danger", "request timed out");
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0]).toMatchObject({ kind: "notice", text: "request timed out ×3" });
  feed = withNotice(feed, "danger", "something else");
  feed = withNotice(feed, "danger", "request timed out");
  expect(feed.items).toHaveLength(3);
});

test("people coming and going leave no line in the chat", () => {
  const person = { id: "p_bek", name: "bek", role: "viewer", connected: true, sealed: false } as never;
  const joined = absorb(emptyFeed(), { type: "participant.joined", participant: person } as unknown as Event, new Projection());
  const left = absorb(joined, { type: "participant.left", participant_id: "p_bek" } as unknown as Event, new Projection());
  expect(left.items).toEqual([]);
});

test("someone put out is named, not shown by their id", () => {
  const projection = new Projection();
  const person = { id: "p_hub_a_mem", name: "Member B", role: "viewer", connected: true, sealed: false } as never;
  const at = (seq: number, event: unknown) => ({ seq, id: `e${seq}`, ts: "2026-12-09T12:00:00Z", actor_id: null, event }) as never;
  projection.apply(at(1, { type: "participant.joined", participant: person }));
  const revoked = { type: "participant.revoked", participant_id: "p_hub_a_mem" } as unknown as Event;
  projection.apply(at(2, revoked));
  const feed = absorb(emptyFeed(), revoked, projection);
  expect(feed.items[0]).toMatchObject({ kind: "notice", text: "access revoked for Member B" });
});

test("a file attached is a line the screen can tell from the conversation", () => {
  const attached = { type: "attachment.added", attachment: { id: "a_1", name: "plan.pdf", owner_id: "p_alia" } } as unknown as Event;
  const feed = absorb(emptyFeed(), attached, new Projection());
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0]).toMatchObject({ kind: "notice", tone: "dim", code: ATTACHED_NOTICE });
});

test("a welcome again, when the host renews the token, does not repeat the demo note", () => {
  const welcome = { type: "session.welcome", room: "r_1", token: "t", participant: { id: "p_host" }, base_policy: [], agent: "demo" } as unknown as Event;
  let feed = absorb(emptyFeed(), welcome, new Projection());
  feed = absorb(feed, { type: "chat.posted" } as unknown as Event, new Projection());
  const before = feed.items.length;
  feed = absorb(feed, welcome, new Projection());
  expect(feed.items).toHaveLength(before);
  expect(feed.items.filter((item) => item.kind === "notice" && item.text.startsWith("demo agent"))).toHaveLength(1);
});
