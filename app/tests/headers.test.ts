// What the hosted web app is served with. The page's own policy, which says what may run in it, is in
// index.html and vite.config.ts; a page cannot say there who may frame it, so that is a header.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as { headers: { source: string; headers: { key: string; value: string }[] }[] };

test("no other site can frame the app, and the app can still frame its own canvas page", () => {
  const [all] = config.headers;
  expect(all!.source).toBe("/(.*)");
  const header = (key: string) => all!.headers.find((item) => item.key === key)?.value;
  // 'self' and not 'none': SiteDoc shows the agent's pages in ./assets/canvas-frame.html.
  expect(header("Content-Security-Policy")).toBe("frame-ancestors 'self'");
  expect(header("X-Frame-Options")).toBe("SAMEORIGIN");
  expect(header("X-Content-Type-Options")).toBe("nosniff");
});
