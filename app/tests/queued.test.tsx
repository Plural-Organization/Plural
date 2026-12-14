// The messages waiting for the agent: in order above the box, each with what its reader may do to it.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("~/i18n", async () => ({ t: (await import("./i18nMock")).t, lang: () => "en" }));
vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn(), openExternal: vi.fn() }));
import { QueuedPrompts } from "../src/components/chat/QueuedPrompts";

const none = () => undefined;

test("nothing waiting draws nothing", () => {
  expect(renderToStaticMarkup(<QueuedPrompts items={[]} busy={null} onEdit={none} onRemove={none} />)).toBe("");
});

test("one's own message can be edited or removed, someone else's only removed by the host, and a skill's only removed", () => {
  const html = renderToStaticMarkup(
    <QueuedPrompts
      busy={null}
      onEdit={none}
      onRemove={none}
      items={[
        { id: "pm_1", text: "then run the tests", author: null, via: null, canEdit: true, canRemove: true },
        { id: "pm_2", text: "and the docs", author: "Alia", via: null, canEdit: false, canRemove: true },
        { id: "pm_3", text: "summarise", author: null, via: "skill:caveman", canEdit: false, canRemove: true },
      ]}
    />,
  );
  expect(html.indexOf("then run the tests")).toBeLessThan(html.indexOf("and the docs"));
  expect(html).toContain("Alia:");
  expect(html).toContain(">caveman<");
  expect(html.match(/aria-label="Edit the queued message"/g)).toHaveLength(1);
  expect(html.match(/aria-label="Remove the queued message"/g)).toHaveLength(3);
});

test("a long paste goes aside as a card; a line or a short snippet stays in the box", async () => {
  const { pastesAsCard } = await import("../src/components/chat/Composer");
  expect(pastesAsCard("fix the login test")).toBe(false);
  expect(pastesAsCard("a\nb\nc")).toBe(false);
  expect(pastesAsCard(Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n"))).toBe(true);
  expect(pastesAsCard("x".repeat(2000))).toBe(true);
});

test("a long message folds in the conversation; a short one does not", async () => {
  const { longMessage } = await import("../src/components/chat/Timeline");
  expect(longMessage("hello")).toBe(false);
  expect(longMessage(Array.from({ length: 30 }, () => "row").join("\n"))).toBe(true);
});
