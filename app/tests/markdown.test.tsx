import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Markdown } from "../src/components/chat/Markdown";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));

const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

test("never renders raw html from the model", () => {
  const html = render('<img src=x onerror="alert(1)"> <script>alert(1)</script>');
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<script");
  expect(html).toContain("&lt;script&gt;");
});

test("links only to http and https", () => {
  expect(render("[docs](https://example.com)")).toContain('href="https://example.com"');
  expect(render("[bad](javascript:alert(1))")).not.toContain("href");
});

test("names files as links that open beside the chat, only where a session can open them", async () => {
  const { OpenFile, fileRef } = await import("../src/components/chat/FileLink");
  expect(fileRef("src/plural/adapter.py:130")).toEqual({ path: "src/plural/adapter.py", line: 130 });
  expect(fileRef("plan.md")).toEqual({ path: "plan.md", line: null });
  expect(fileRef("0.4.5")).toBeNull();
  expect(fileRef("npm test")).toBeNull();
  expect(fileRef("src/plural")).toBeNull();
  const opened = renderToStaticMarkup(
    <OpenFile value={() => {}}>
      <Markdown text={"See `src/a.ts:3` and [plan](docs/plan.md)."} />
    </OpenFile>,
  );
  expect(opened).toContain('title="src/a.ts:3"');
  expect(opened).toContain('title="docs/plan.md"');
  expect(render("See `src/a.ts:3` and [plan](docs/plan.md).")).not.toContain("<button");
});
