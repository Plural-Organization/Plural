import { expect, test } from "vitest";
import { emptyFeed, withNotice } from "../src";

test("the same notice again in a row is one line with a count", () => {
  let feed = emptyFeed();
  for (let n = 0; n < 3; n += 1) feed = withNotice(feed, "danger", "request timed out");
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0]).toMatchObject({ kind: "notice", text: "request timed out ×3" });
  feed = withNotice(feed, "danger", "something else");
  feed = withNotice(feed, "danger", "request timed out");
  expect(feed.items).toHaveLength(3);
});
