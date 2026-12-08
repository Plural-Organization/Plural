import { expect, test } from "vitest";
import { absorb, emptyFeed, Projection, withNotice, type Event } from "../src";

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
  const person = { id: "p_bek", name: "bek", role: "viewer", connected: true } as never;
  const joined = absorb(emptyFeed(), { type: "participant.joined", participant: person } as unknown as Event, new Projection());
  const left = absorb(joined, { type: "participant.left", participant_id: "p_bek" } as unknown as Event, new Projection());
  expect(left.items).toEqual([]);
});
