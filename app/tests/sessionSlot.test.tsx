// The session on screen goes inert while a channel lies over it, so a stray "y" answers nothing there.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { channelCovers, SessionSlot } from "../src/components/SessionSlot";

test("a channel over the main area covers the session; settings or Mission control over it do not", () => {
  expect(channelCovers({ channel: "general", topic: null }, true, false, false)).toBe(true);
  expect(channelCovers(null, true, false, false)).toBe(false);
  expect(channelCovers({ channel: "general", topic: null }, true, true, false)).toBe(false);
  expect(channelCovers({ channel: "general", topic: null }, true, false, true)).toBe(false);
});

test("the shown session under a channel is inert and hidden from a screen reader", () => {
  const html = renderToStaticMarkup(<SessionSlot shown covered><textarea /></SessionSlot>);
  expect(html).toMatch(/^<div[^>]* inert=""/);
  expect(html).toContain('aria-hidden="true"');
});

test("the shown session with nothing over it takes keys as before", () => {
  const html = renderToStaticMarkup(<SessionSlot shown covered={false}><textarea /></SessionSlot>);
  expect(html).not.toContain("inert");
  expect(html).not.toContain("aria-hidden");
});
