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
