import { expect, test } from "vitest";
import { continuedBy } from "../src/lib/continueLink.ts";
import { sharedOnLoad } from "../src/lib/joinLink.ts";
import { askForApp, linkForApp, type Opened } from "../src/lib/openInApp.ts";
import { invitedBy } from "../src/lib/orgInvite.ts";

const INVITE = "ws://127.0.0.1:7777/r_1?invite=abc";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const EDGE = `${CHROME} Edg/143.0.0.0`;
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

/** A tab at an address in a browser: what it asked the system to open, over any number of loads. */
function tab(userAgent = CHROME, origin = "https://plrl.host", maxTouchPoints = 0) {
  const asked: string[] = [];
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const load = (opened: Partial<Opened>) => askForApp({ join: "", org: "", ...opened }, { origin, assign: (url) => void asked.push(String(url)) }, { userAgent, maxTouchPoints }, () => storage);
  return { asked, kept, load };
}

test("a session link and an organization's invite reach the app as it reads them", () => {
  expect(sharedOnLoad(new URL(linkForApp({ join: INVITE, org: "" })!))).toBe(INVITE);
  expect(invitedBy(new URL(linkForApp({ join: "", org: "a b" })!).hash)).toBe("a b");
  expect(linkForApp({ join: "not a link", org: "" })).toBeNull();
  expect(linkForApp({ join: "", org: "" })).toBeNull();
});

test("a link to another agent's session reaches the app, and one that names something else does nothing", () => {
  const id = "claude-code:0f3c-9a";
  expect(continuedBy(`#continue=${encodeURIComponent(id)}`)).toBe(id);
  expect(continuedBy(new URL(linkForApp({ join: "", org: "", session: id })!).hash)).toBe(id);
  const page = tab();
  page.load({ session: id });
  expect(page.asked).toEqual([linkForApp({ join: "", org: "", session: id })]);
  for (const other of ["#continue=r_1", "#continue=codex:../../etc", "#continue=codex:", `#continue=codex:${"x".repeat(101)}`, "#join=x", ""]) expect(continuedBy(other)).toBe("");
});

test.each([CHROME, EDGE, FIREFOX])("a page opened with a link asks for the app by itself: %s", (userAgent) => {
  const page = tab(userAgent);
  page.load({ join: INVITE });
  expect(page.asked).toEqual([linkForApp({ join: INVITE, org: "" })]);
});

test("it asks once for each link, and keeps no pass to know that", () => {
  const page = tab();
  page.load({ org: "code" });
  page.load({ org: "code" });
  expect(page.asked).toHaveLength(1);
  expect([...page.kept.values()].join()).not.toContain("code");
  page.load({ org: "other" });
  expect(page.asked).toHaveLength(2);
});

test("it does not ask in Safari, on a phone or tablet, off the hosted page, or with nothing to open", () => {
  for (const page of [tab(SAFARI), tab(ANDROID), tab(SAFARI, "https://plrl.host", 5), tab(CHROME, "http://localhost:5960")]) {
    page.load({ join: INVITE });
    expect(page.asked).toEqual([]);
  }
  const plain = tab();
  plain.load({});
  expect(plain.asked).toEqual([]);
});

test("where the tab keeps nothing it does not ask, or it would on every load", () => {
  const asked: string[] = [];
  askForApp({ join: INVITE, org: "" }, { origin: "https://plrl.host", assign: (url) => void asked.push(String(url)) }, { userAgent: CHROME, maxTouchPoints: 0 }, () => {
    throw new Error("denied");
  });
  expect(asked).toEqual([]);
});
