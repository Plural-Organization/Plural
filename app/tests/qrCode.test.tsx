import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { QrCode } from "../src/components/setup/QrCode.tsx";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));

test("a pairing link becomes a square code of dark modules on white", () => {
  const markup = renderToStaticMarkup(<QrCode text="https://plrl.host/app/#pair=eyJtYWNoaW5lIjoibV8xIn0" label="Scan" />);
  const [, size] = /viewBox="0 0 (\d+) \1"/.exec(markup) ?? [];
  expect(Number(size)).toBeGreaterThanOrEqual(25);
  expect(markup).toContain('fill="#000"');
  expect((markup.match(/h1v1h-1z/g) ?? []).length).toBeGreaterThan(100);
});
