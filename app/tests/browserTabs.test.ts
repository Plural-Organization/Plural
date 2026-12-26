// The tabs of the built-in browser: what an address means, whose sign-ins a page has, and what the agent may use.
import type { BrowserAsked } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { addressOf, answerAsk, closeWebTab, dropTabs, goTo, openWebTab, pickWebTab, tabsOf, TABS_MAX, updateTab } from "~/session/browser";

vi.mock("~/platform", () => ({ shell: () => ({ browserForget: () => undefined }) }));

const ROOM = "room";
beforeEach(() => dropTabs(ROOM));
const ask = (more: Partial<BrowserAsked>): BrowserAsked => ({ type: "browser.asked", ask_id: "a", act: "page", ...more }) as BrowserAsked;

test("a port, an address and words each open what a browser would", () => {
  expect(addressOf("5173")).toBe("http://localhost:5173/");
  expect(addressOf("localhost:3000/a")).toContain("localhost:3000");
  expect(addressOf("https://localhost:8443/")).toBe("https://localhost:8443/");
  expect(addressOf("example.com")).toBe("https://example.com/");
  expect(addressOf("react hooks")).toBe("https://www.google.com/search?q=react%20hooks");
  expect(addressOf("react")).toBe("https://www.google.com/search?q=react");
});

test("nothing but web pages opens", () => {
  for (const text of ["", "javascript:alert(1)", "file:///etc/passwd", "https://me:secret@a.com/"]) expect(addressOf(text)).toBeNull();
});

test("this computer's page is the work's, a site a person opens is their own, and going between them changes the page", () => {
  const id = openWebTab(ROOM, "http://localhost:5173/")!;
  expect(tabsOf(ROOM).tabs[0]!.jar).toBe("work");
  const { made } = tabsOf(ROOM).tabs[0]!;
  goTo(ROOM, id, "https://a.com/");
  expect(tabsOf(ROOM).tabs[0]!).toMatchObject({ jar: "own", src: "https://a.com/" });
  expect(tabsOf(ROOM).tabs[0]!.made).toBeGreaterThan(made);
});

test("closing the picked tab picks the next one, and the last leaves none", () => {
  const [a, b, c] = ["1", "2", "3"].map((port) => openWebTab(ROOM, `http://localhost:${port}/`)!);
  pickWebTab(ROOM, b!);
  closeWebTab(ROOM, b!);
  expect(tabsOf(ROOM).picked).toBe(c);
  closeWebTab(ROOM, c!);
  expect(tabsOf(ROOM).picked).toBe(a);
  closeWebTab(ROOM, a!);
  expect(tabsOf(ROOM)).toEqual({ tabs: [], picked: null });
});

test("there are only so many tabs", () => {
  for (let index = 0; index < TABS_MAX; index++) expect(openWebTab(ROOM)).not.toBeNull();
  expect(openWebTab(ROOM)).toBeNull();
});

test("the agent neither sees nor uses a tab the person opened on a site", async () => {
  const own = openWebTab(ROOM, "https://bank.example/")!;
  updateTab(ROOM, own, { title: "Balance" });
  expect((await answerAsk(ROOM, ask({ act: "tabs" }), () => undefined)).text).not.toContain("bank");
  for (const act of ["page", "picture", "click", "close"] as const) {
    const answer = await answerAsk(ROOM, ask({ act, tab: own }), () => undefined);
    expect(answer.ok).toBe(false);
    expect(answer.text).not.toContain("bank");
  }
  expect((await answerAsk(ROOM, ask({ act: "page" }), () => undefined)).ok).toBe(false);
  expect(tabsOf(ROOM).tabs).toHaveLength(1);
});
