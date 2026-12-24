// Reading a change in chapters (ADR 0060): what is listed, where "next" goes, and what a remark says.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { nextUnread, placePrompt, sectionsOf, StoryPage } from "../src/components/canvas/StoryView";
import { piecesOf, tell, type Story } from "../src/lib/chapters";
import type { WorkFile } from "../src/platform";
import { toTell, type StoryState } from "../src/state/story";

vi.mock("~/i18n", async () => (await import("./i18nMock")));

const file = (path: string, line: string): WorkFile => ({ path, from: null, group: "modified", staged: false, unstaged: true, added: 1, removed: 0, binary: false, cut: false, text: `--- a/${path}\n+++ b/${path}\n@@ -1,0 +1,1 @@\n+${line}\n` });
const pieces = piecesOf([file("src/a.ts", "one"), file("src/b.ts", "two"), file("src/c.ts", "three"), file("tests/a.test.ts", "t")]);
const story: Story = { title: "Refunds from the order", text: "By hand before.", before: ["Order", "Stripe"], after: ["Order", "Refund"], chapters: [{ title: "Stripe is asked", line: "Once.", text: "Key.", pieces: [pieces[0]!.key] }, { title: "The button", line: "Asks.", text: "", pieces: [pieces[1]!.key] }] };
const state = (more: Partial<StoryState> = {}): StoryState => ({ story, known: [], read: [], busy: false, problem: null, pieces, told: tell(more.story === undefined ? story : more.story, pieces), isRead: new Set(), tellIt: () => undefined, mark: () => undefined, ...more });
const shown = (from: StoryState, running = false) => renderToStaticMarkup(<StoryPage state={from} running={running} onAsk={() => undefined} />);

test("the chapters come first, then what they leave out, then what may be skimmed", () => {
  expect(sectionsOf(state()).map((section) => [section.number, section.pieces.length])).toEqual([[1, 1], [2, 1], [null, 1], [null, 1]]);
  const page = shown(state());
  for (const text of ["Refunds from the order", "Stripe is asked", "Not in the story", "Can be skimmed", "Read: 0 of 3", "Read from the first chapter"]) expect(page).toContain(text);
  expect(page).not.toContain("nothing is left out");
});

test("a chapter whose code changed says that its words are old, and so does the whole", () => {
  const old = "The code has changed since this was written";
  expect(shown(state())).not.toContain(old);
  const left = pieces.slice(1);
  expect(shown(state({ pieces: left, told: tell(story, left) })), "a chapter is gone").toContain(old);
  const more: Story = { ...story, chapters: [{ ...story.chapters[0]!, pieces: [pieces[0]!.key, "gone"] }, story.chapters[1]!] };
  const page = shown(state({ story: more, told: tell(more, pieces) }));
  expect(page).toContain(old);
  expect(page.match(/Its code has changed/g)).toHaveLength(1);
});

test("next is the first one not read, around the end, and never what may be skimmed", () => {
  const sections = sectionsOf(state());
  const [first, second, untold] = sections.map((section) => section.id);
  const read = new Set([pieces[1]!.key]);
  expect(nextUnread(sections, null, new Set())).toBe(first);
  expect(nextUnread(sections, first!, read)).toBe(untold);
  expect(nextUnread(sections, untold!, read)).toBe(first);
  expect(nextUnread(sections, second!, new Set(pieces.slice(0, 3).map((piece) => piece.key)))).toBeNull();
});

test("before it is told it says what that takes, and waits for the agent", () => {
  expect(shown(state({ story: null }))).toContain("Tell it in chapters");
  expect(shown(state({ story: null }), true)).toContain("Wait for the agent to finish");
  expect(shown(state({ story: null, busy: true }))).toContain("The agent is telling the change");
  expect(shown(state({ story: null, problem: "no model" }))).toContain("no model");
  expect(shown(state({ pieces: [] }))).toContain("No changes");
});

test("a change of nothing but tests is told all the same", () => {
  expect(toTell(pieces).quiet).toEqual([pieces[3]]);
  expect(toTell(pieces.slice(3))).toEqual({ loud: [pieces[3]], quiet: [] });
});

test("a remark says where it is about", () => {
  expect(placePrompt({ path: "src/a.ts", line: { kind: "add", text: "  one", old: null, new: 4 } }, "why?")).toBe("src/a.ts:4\n> + one\n\nwhy?");
  expect(placePrompt({ path: "src/a.ts", line: { kind: "del", text: "x", old: 7, new: null } }, "why?")).toBe("src/a.ts:7\n> - x\n\nwhy?");
  expect(placePrompt({ path: "src/a.ts", line: null }, "why?")).toBe("src/a.ts\n\nwhy?");
  expect(placePrompt({ chapter: "The button", paths: ["a", "b"] }, "why?")).toBe("The button (a, b)\n\nwhy?");
});
