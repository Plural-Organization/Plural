// A story keeps up with its code (ADR 0060): what a colleague gets must not contradict what was pushed.
import { beforeEach, expect, test, vi } from "vitest";
import { shareStory, storyNow } from "../src/state/story";

const at = vi.hoisted(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
  return { lines: ["one"], asked: [] as string[], sent: [] as string[], title: "First", fails: false };
});
vi.mock("~/i18n", async () => ({ ...(await import("./i18nMock")), lang: () => "en", LANGUAGES: [{ value: "en", label: "English" }] }));
vi.mock("~/platform", () => ({
  reason: String,
  daemon: () => ({ worktree: () => Promise.resolve({ base_ref: "origin/main" }) }),
  shell: () => ({ gitWork: () => Promise.resolve({ files: at.lines.map((line, index) => ({ path: `src/${index}.ts`, from: null, group: "modified", staged: false, unstaged: true, added: 1, removed: 0, binary: false, cut: false, text: `--- a/x\n+++ b/x\n@@ -1,0 +1,1 @@\n+${line}\n` })) }) }),
}));
vi.mock("../src/state/hub", () => ({ hub: () => ({ tellTask: (task: string, story: { title: string }) => (at.sent.push(`${task} ${story.title}`), Promise.resolve(story)) }) }));
vi.mock("../src/state/mission", () => ({ linkOf: () => ({}) }));
vi.mock("../src/state/inboxRun", () => ({
  askIn: (_link: unknown, _name: string, question: string) => {
    at.asked.push(question);
    return at.fails ? Promise.reject(new Error("no model")) : Promise.resolve(JSON.stringify({ title: at.title, chapters: [{ title: "All", hunks: at.lines.map((_, index) => index + 1) }] }));
  },
}));

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const told = (room: string) => localStorage.setItem("plural.desktop.stories", JSON.stringify([[`${room}/`, { story: { title: "Old", text: "", before: [], after: [], chapters: [{ title: "C", line: "", text: "", pieces: ["gone"] }] }, known: ["gone"], read: [] }]]));

beforeEach(() => Object.assign(at, { asked: [], sent: [], fails: false }));

// The stories are read from the disk once, so all of it is one session's life.
test("the old story goes with the push, and the new one after it; an unchanged change costs nothing", async () => {
  told("r");
  at.fails = true;
  await shareStory("r", "t1");
  await settled();
  expect([at.sent, at.asked.length], "the agent could not: the old one stays").toEqual([["t1 Old"], 1]);

  at.fails = false;
  await shareStory("r", "t1");
  expect(at.sent.at(-1), "nobody waits for the model").toBe("t1 Old");
  await settled();
  expect(at.sent).toEqual(["t1 Old", "t1 Old", "t1 First"]);

  at.asked = [];
  expect((await storyNow("r"))?.title).toBe("First");
  expect(at.asked).toEqual([]);

  Object.assign(at, { lines: ["one", "two"], title: "Second" });
  expect((await storyNow("r"))?.title, "code that came after is another change too").toBe("Second");
  expect(at.asked[0]).toContain("+two");
});

test("a change nobody had told is not told by itself", async () => {
  await shareStory("other", "t2");
  await settled();
  expect([await storyNow("other"), at.asked, at.sent]).toEqual([null, [], []]);
});
