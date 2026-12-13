// The page `plural login` opens: the code in its address is never shown to compare against, the person types theirs.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { AskingCode } from "../src/components/DeviceScreen.tsx";
import { sameDeviceCode } from "../src/shell/accounts.ts";

vi.mock("~/platform", () => ({ reason: String, shell: vi.fn() }));
vi.mock("~/i18n", () => ({ t: (text: string) => text }));

const render = (initial = "") => renderToStaticMarkup(<AskingCode code="K7QF-29XD" busy={false} problem={null} onDecide={() => undefined} initial={initial} />);
const linkDisabled = (html: string) => /<button[^>]*\sdisabled=""[^>]*>Link this computer/.test(html);

test("the code from the address is not on the page, and Link waits for the person's own", () => {
  const html = render();
  expect(html).not.toMatch(/K7QF|29XD/i);
  expect(linkDisabled(html)).toBe(true);
  expect(html).toContain("If you did not just run `plural login` yourself, close this page.");
  expect(linkDisabled(render("K7QF-0000"))).toBe(true);
  expect(linkDisabled(render("k7qf 29xd"))).toBe(false);
});

test("a typed code matches however it is spaced or cased, and nothing typed never does", () => {
  expect(sameDeviceCode("k7qf29xd", "K7QF-29XD")).toBe(true);
  expect(sameDeviceCode(" K7QF - 29XD ", "K7QF-29XD")).toBe(true);
  expect(sameDeviceCode("K7QF-29XE", "K7QF-29XD")).toBe(false);
  expect(sameDeviceCode("--", "--")).toBe(false);
});
