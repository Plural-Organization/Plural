// How a finished turn folds: one line naming the files it changed, its failures open on their
// error, its answer in view; the turn still going shows its steps.
import type { FeedItem } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("~/i18n", async () => ({ t: (await import("./i18nMock")).t, lang: () => "en" }));
vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn(), openExternal: vi.fn() }));
import { Timeline } from "../src/components/chat/Timeline";

const prompt = (id: string, text: string): FeedItem => ({ kind: "user", id, participantId: "me", name: "Me", role: "host", viaProposal: false, text });
const said = (id: string, text: string): FeedItem => ({ kind: "assistant", id, text, streaming: false });
const tool = (id: string, name: string, args: Record<string, unknown>, extra: Partial<Extract<FeedItem, { kind: "tool" }>> = {}): FeedItem => ({
  kind: "tool",
  id,
  call: { id, name, args: args as never, risk: "exec", subject: String(Object.values(args)[0] ?? "") },
  status: "ok",
  output: "",
  diff: null,
  live: "",
  ...extra,
});
const diff = (path: string) => `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,2 @@\n-old\n+new\n+more\n`;
const failing = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");

const items: FeedItem[] = [
  prompt("p1", "fix the login"),
  tool("t1", "read", { path: "src/auth.ts" }),
  said("m1", "The token is stale; changing it."),
  tool("t2", "edit", { path: "app/src/components/chat/Timeline.tsx" }, { diff: diff("Timeline.tsx") }),
  tool("t3", "edit", { path: "app/src/components/chat/work.ts" }, { diff: diff("work.ts") }),
  tool("t4", "write", { path: "docs/notes.md" }),
  tool("t5", "bash", { command: "npm test" }, { status: "failed", output: failing }),
  said("m2", "Fixed: the token was stale."),
  prompt("p2", "now the logout"),
  tool("t6", "bash", { command: "rg logout" }),
  tool("t7", "read", { path: "src/logout.ts" }),
];

test("a finished turn folds into one line that names what it changed", () => {
  const html = renderToStaticMarkup(<Timeline items={items} meId="me" activity={null} />);
  expect(html).toContain("Edited");
  expect(html).toContain("Timeline.tsx");
  expect(html).toContain("work.ts");
  expect(html).toContain("+1"); // notes.md, by count
  expect(html).toContain("read 1 file, ran 1 command");
  expect(html).toContain("1 failed");
  // The agent's words in the middle fold in; its answer stays.
  expect(html).not.toContain("The token is stale");
  expect(html).toContain("Fixed: the token was stale.");
  // The file names are never cut to fit: the line wraps.
  expect(html).not.toMatch(/truncate[^>]*>[^<]*Timeline\.tsx/);
});

test("a failed step of a folded turn shows open, on the end of its output", () => {
  const html = renderToStaticMarkup(<Timeline items={items} meId="me" activity={null} />);
  expect(html).toContain("line 30");
  expect(html).toContain("line 19");
  expect(html).not.toContain("line 18\n");
  expect(html).toContain("Show all 30 lines");
});

test("the last turn's finished calls fold into one line of what they did", () => {
  const html = renderToStaticMarkup(<Timeline items={items} meId="me" activity={null} />);
  expect(html).toContain("Ran 1 command, read 1 file");
  expect(html).not.toContain("src/logout.ts");
});

test("an imported history says where it came from, how old it is and who goes on with it", () => {
  const imported = [prompt("p0", "[Continued from Codex; a copy as of 2026-12-09T14:20+00:00; its first 12 exchanges were left out]\n\nmake it dark"), said("m0", "Done.")];
  const html = renderToStaticMarkup(<Timeline items={imported} meId="me" activity={null} agent="Claude Code · sonnet" />);
  expect(html).toContain("History from Codex");
  expect(html).toContain("a copy as of");
  expect(html).toContain("12 earlier exchanges left out");
  expect(html).toContain("Continues with Claude Code · sonnet");
  expect(html).not.toContain("[Continued from");
  expect(html).toContain("make it dark");
});

test("a turn still at work stays open when a new prompt comes in after it", () => {
  const live: FeedItem[] = [
    prompt("p1", "run the tests"),
    tool("t1", "read", { path: "package.json" }),
    tool("t2", "bash", { command: "npm test" }, { status: "running", live: "running 12 tests" }),
    prompt("p2", "and then lint"),
  ];
  const html = renderToStaticMarkup(<Timeline items={live} meId="me" activity={null} />);
  expect(html).toContain("npm test");
  expect(html).toContain("package.json");
  expect(html).not.toContain("ran 1 command");
});

test("a question to a person stays out of the fold and is not counted as a sub-agent", () => {
  const asked: FeedItem[] = [
    prompt("p1", "tidy up"),
    tool("t1", "read", { path: "a.ts" }),
    tool("q1", "ask_user", { question: "Delete the old migrations?" }, { output: "yes" }),
    tool("t2", "bash", { command: "rm -r migrations/old" }),
    said("m1", "Done."),
    prompt("p2", "thanks"),
  ];
  const html = renderToStaticMarkup(<Timeline items={asked} meId="me" activity={null} />);
  expect(html).toContain("Delete the old migrations?");
  expect(html).not.toContain("sub-agent");
  expect(html).toContain("Read 1 file, ran 1 command");
});

test("a failure the agent got past folds away; one it ended on stays open", () => {
  const recovered: FeedItem[] = [
    prompt("p1", "find it"),
    tool("g1", "grep", { pattern: "nothing" }, { status: "failed", output: "no match here" }),
    tool("g2", "grep", { pattern: "login" }, { output: "src/a.ts" }),
    tool("b1", "bash", { command: "npm run lint" }, { status: "failed", output: "lint broke" }),
    tool("b2", "bash", { command: "npm test" }, { status: "failed", output: "tests broke" }),
    said("m1", "Found it, but the build is red."),
    prompt("p2", "next"),
  ];
  const html = renderToStaticMarkup(<Timeline items={recovered} meId="me" activity={null} />);
  expect(html).toContain("3 failed");
  expect(html).not.toContain("nothing"); // the empty grep folded away
  expect(html).toContain("npm run lint"); // still failing, shown closed
  expect(html).not.toContain("lint broke");
  expect(html).toContain("tests broke"); // the turn ended on it: open
});

test("a file the agent read keeps its line numbers apart from the code, so a copy is the code alone", async () => {
  const { readLines } = await import("../src/components/chat/Timeline");
  expect(readLines("     1  const a = 1\n     2  \n     3  export { a }\n[lines 1-3 of 9; read on with offset=3]")).toEqual({
    numbers: ["1", "2", "3", null],
    code: "const a = 1\n\nexport { a }\n[lines 1-3 of 9; read on with offset=3]",
  });
  expect(readLines("     7→def f():")).toEqual({ numbers: ["7"], code: "def f():" });
  expect(readLines("total 3\napp.ts\ncalc.py")).toBeNull();
});

test("a message sent with a skill names the skill in a chip, not as a raw command", () => {
  const html = renderToStaticMarkup(<Timeline items={[{ ...prompt("p1", "explain the layout"), via: "skill:caveman" } as FeedItem]} meId="me" activity={null} />);
  expect(html).toContain(">caveman<");
  expect(html).not.toContain("/skill:caveman");
});

test("files put back after an answer are told below it, also once the turn is folded", () => {
  const restored: FeedItem = { kind: "notice", id: "n1", tone: "dim", text: "restored shop.py", code: "restored" };
  const html = renderToStaticMarkup(<Timeline items={[prompt("a", "first"), said("b", "the answer"), restored, prompt("c", "second")]} meId="me" activity={null} />);
  const places = ["first", "the answer", "shop.py", "second"].map((text) => html.indexOf(text));
  expect(places).not.toContain(-1);
  expect([...places].sort((x, y) => x - y)).toEqual(places);
});
