// Tasks in the inbox of the title bar (ADR 0057).
import type { TeamTask } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Inbox } from "../src/state/hub";
import type { Bell } from "../src/components/TitleActivity";

vi.mock("../src/lib/analytics", () => ({ trackCommand: () => undefined }));
vi.mock("../src/platform", () => ({ clientInfo: () => ({}), daemon: () => ({}), reason: String }));

vi.mock("~/i18n", () => ({ lang: () => "en", t: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "") }));

vi.mock("../src/state/inboxRules", () => ({ useInboxRules: () => [] }));

const nothing = () => undefined;
const task = { id: "tsk_1", organization_id: "org_1", channel_id: "chn_1", title: "Refund button", offered_by: "a_col", offered_to: "a_me", created_by: "a_col", updated_at: "2026-12-06T00:00:00Z" } as TeamTask;
const inbox: Inbox = { items: [], sent: null, offers: [task], reviews: [], news: [], channels: { chn_1: "checkout" }, members: { org_1: [{ account_id: "a_col", name: "Aliya" }] as Inbox["members"][string] } };

test("an offered task says who offers it and where, and is not taken from the row", async () => {
  const { OfferRow } = await import("../src/components/TitleActivity");
  const html = renderToStaticMarkup(<OfferRow task={task} inbox={inbox} onOpen={nothing} onChanged={nothing} />);
  expect(html).toContain("New task for you: Refund button");
  expect(html).toContain("Aliya, #checkout");
  expect(html).toContain("Look and take");
  expect(html).toContain("Not now");
});

test("the bell counts an offered task until it is answered", async () => {
  const { TitleActivity } = await import("../src/components/TitleActivity");
  const bell = (given: Partial<Inbox>): Bell => ({ open: false, tab: "work", onOpenChange: nothing, onTab: nothing, inbox: { ...inbox, offers: [], ...given }, onInboxChanged: nothing, onItem: nothing, onTask: nothing, onRoom: nothing });
  const count = '<span class="tabular-nums">1</span>';
  expect(renderToStaticMarkup(<TitleActivity cards={[]} onOpen={nothing} bell={bell({ offers: [task] })} />)).toContain(count);
  expect(renderToStaticMarkup(<TitleActivity cards={[]} onOpen={nothing} bell={bell({ reviews: [task] })} />)).toContain(count);
  // News wait for nothing.
  expect(renderToStaticMarkup(<TitleActivity cards={[]} onOpen={nothing} bell={bell({ news: [{ ...task, last_verb: "take" }] })} />)).not.toContain(count);
});

test("work to look at leads to its pull request, and its end is said by the person", async () => {
  const { ReviewRow } = await import("../src/components/TitleActivity");
  const sent = { ...task, state: "review", taken_by: "a_col", reviewer: "a_me", pull_request: "https://github.com/acme/shop/pull/412" } as TeamTask;
  const html = renderToStaticMarkup(<ReviewRow task={sent} inbox={inbox} onOpen={nothing} onChanged={nothing} />);
  expect(html).toContain("Look at the work: Refund button");
  expect(html).toContain("Aliya, #checkout, PR 412");
  expect(html).toContain('href="https://github.com/acme/shop/pull/412"');
  expect(html).toContain("I looked at it");
});

test("news say what happened to a task and who did it", async () => {
  const { News } = await import("../src/components/TitleActivity");
  const by = { last_by: "a_col", last_at: "2026-12-06T00:00:00Z" };
  const done = { ...task, ...by, id: "tsk_2", title: "Limit", last_verb: "done", pull_request: "https://github.com/acme/shop/pull/412" } as TeamTask;
  const html = renderToStaticMarkup(<News tasks={[{ ...task, ...by, last_verb: "take" }, done]} inbox={inbox} onOpen={nothing} />);
  expect(html).toContain("Aliya took “Refund button”");
  expect(html).toContain("“Limit” is done, PR 412");
  const many = Array.from({ length: 7 }, (_, at) => ({ ...done, id: `t${at}` }));
  expect(renderToStaticMarkup(<News tasks={many} inbox={inbox} onOpen={nothing} />)).toContain("Show all (7)");
});
