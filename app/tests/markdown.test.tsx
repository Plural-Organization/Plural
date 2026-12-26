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

test("draws a list of tasks as boxes, ticked or not", () => {
  const html = render("- [x] tests\n- [ ] docs\n- [link] stays");
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html).not.toContain("[x]");
  expect(html).toContain("[link] stays");
});

test("links only to http and https", () => {
  expect(render("[docs](https://example.com)")).toContain('href="https://example.com"');
  expect(render("[bad](javascript:alert(1))")).not.toContain("href");
});

test("names files as links that open beside the chat, only where a session can open them", async () => {
  const { OpenFile, fileRef } = await import("../src/components/chat/FileLink");
  expect(fileRef("src/plural/adapter.py:130")).toEqual({ path: "src/plural/adapter.py", line: 130 });
  expect(fileRef("plan.md")).toEqual({ path: "plan.md", line: null });
  expect(fileRef("заметки/план.md:7")).toEqual({ path: "заметки/план.md", line: 7 });
  expect(fileRef("0.4.5")).toBeNull();
  expect(fileRef("npm test")).toBeNull();
  expect(fileRef("src/plural")).toBeNull();
  for (const path of ["~/Downloads/Отчёт за май (1).pdf", "/Users/me/My files/plan.md", "../Other folder/a.ts", "Screenshot 2026-12-25 at 10.41.22.png", "report (1).pdf"]) expect(fileRef(path)).toEqual({ path, line: null });
  expect(fileRef("/Users/me/My files/a.ts:12")).toEqual({ path: "/Users/me/My files/a.ts", line: 12 });
  for (const text of ["python main.py", "cat notes.md", "./run.sh notes.md", "GET /api/users.json", "items.map(x).length", "product.price", "window.location", "cat a.txt > b.txt"]) expect(fileRef(text)).toBeNull();
  const linked = renderToStaticMarkup(
    <OpenFile value={() => {}}>
      <Markdown text={"[a](</Users/me/My files/a.pdf>) [b](/Users/me/My files/b (1).pdf) [c](c%20(2).pdf) [`d.ts`](/x/d.ts#L4-L9)"} />
    </OpenFile>,
  );
  expect(linked.match(/title="[^"]*"/g)).toEqual(['title="/Users/me/My files/a.pdf"', 'title="/Users/me/My files/b (1).pdf"', 'title="c (2).pdf"', 'title="/x/d.ts:4"']);
  expect(linked).not.toContain("`");
  const opened = renderToStaticMarkup(
    <OpenFile value={() => {}}>
      <Markdown text={"See `src/a.ts:3` and [plan](docs/plan.md)."} />
    </OpenFile>,
  );
  expect(opened).toContain('title="src/a.ts:3"');
  expect(opened).toContain('title="docs/plan.md"');
  expect(render("See `src/a.ts:3` and [plan](docs/plan.md).")).not.toContain("<button");
});

test("a code fence names its language, its file, or both, and may sit inside a list", async () => {
  const { blocks, fenceInfo } = await import("../src/lib/markdown");
  expect(fenceInfo("ts", "")).toEqual({ lang: "ts" });
  expect(fenceInfo("ts:src/app.ts", "")).toEqual({ lang: "ts", file: "src/app.ts" });
  expect(fenceInfo("src/app.py", "")).toEqual({ lang: "py", file: "src/app.py" });
  expect(fenceInfo("python", 'title="tools/run.py"')).toEqual({ lang: "python", file: "tools/run.py" });
  expect(fenceInfo("", "")).toEqual({ lang: "" });
  expect(blocks("1. Run it:\n   ```bash\n   npm test\n   ```\n")).toContainEqual({ kind: "code", lang: "bash", text: "npm test" });
  expect(blocks("1. one\n   ```\n   x\n   ```\n2. two")).toEqual([
    { kind: "list", ordered: true, items: ["one"] },
    { kind: "code", lang: "", text: "x" },
    { kind: "list", ordered: true, items: ["two"], start: 2 },
  ]);
  // Before, a fence with more than a language fell through as a paragraph of backticks.
  expect(blocks("```ts title=a.ts\nconst a = 1\n```")[0]).toEqual({ kind: "code", lang: "ts", file: "a.ts", text: "const a = 1" });
});

// A message is read again with every word that streams in, so one long line must not hold the page up.
test.each([
  ["a fence", `\`\`\`${" ".repeat(400)}\``],
  ["a table's second line", `a|b\n${" ".repeat(100_000)}x`],
  ["open brackets", "[".repeat(100_000)],
])("a long line is read at once: %s", async (_, text) => {
  const { blocks } = await import("../src/lib/markdown");
  expect(blocks(text)).toHaveLength(1);
  expect(render(text)).toContain("<p");
}, 2_000);

test("a code block shows its file or language, a copy button, and keeps every line", () => {
  const html = render("```ts:src/greet.ts\nconst a = 1\n\nconst b = 2\n```");
  expect(html).toContain("greet.ts");
  expect(html).toContain('aria-label="Copy"');
  expect(html.match(/class="block min-h-\[1lh\]"/g)).toHaveLength(3);
  expect(render("```\nplain\n```")).toContain(">code<");
});

test("a reply being written shows no mark before it is finished", async () => {
  const { whileWriting } = await import("../src/lib/markdown");
  const cases: [string, string][] = [
    ["It is **ver", "It is **ver**"],
    ["It is **", "It is "],
    ["It is **very *", "It is **very **"],
    ["It is **very ", "It is **very**"],
    ["It is **very** good", "It is **very** good"],
    ["Run `npm te", "Run `npm te`"],
    ["Run `", "Run "],
    ["Run `a * b` and `**` too", "Run `a * b` and `**` too"],
    ["An *old", "An *old*"],
    ["2 * 3 * 4", "2 * 3 * 4"],
    ["See [the do", "See the do"],
    ["See [the docs](https://exa", "See the docs"],
    ["See [the docs](https://example.com)", "See [the docs](https://example.com)"],
    ["Text\n\n##", "Text\n"],
    ["Text\n- ", "Text"],
    ["Text\n- [x", "Text"],
    ["- [x] do", "- [x] do"],
    ["Text\n```py", "Text"],
    ["```py\na = `b\n``", "```py\na = `b"],
    ["```py\na = **b", "```py\na = **b"],
    ["Text\n| a | b |", "Text"],
    ["Text\n| a | b |\n", "Text"],
    ["Text\n| a | b |\n|--", "Text"],
    ["| a | b |\n|---|---|\n| **c", "| a | b |\n|---|---|\n| **c**"],
  ];
  for (const [typed, shown] of cases) expect(whileWriting(typed)).toBe(shown);
});

test("a reply reads the same at its end, written out or read from history", () => {
  const text = "# Title\n\nSome **bold** and `code`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- *two*\n\n```ts\nconst a = 1;\n```\n\nThe end.";
  const live = renderToStaticMarkup(<Markdown text={text} streaming />);
  expect(live.replace(' data-streaming=""', "")).toBe(render(text));
});

test("the reveal does not stop on what never shows: a link's address, a table's dashes", async () => {
  const { pastHidden } = await import("../src/lib/markdown");
  const link = "See [the docs](https://example.com/a/long/address) now";
  expect(pastHidden(link, link.indexOf("https") + 3)).toBe(link.indexOf(" now"));
  expect(pastHidden(link, 8)).toBe(8);
  // Not here whole yet: it waits.
  expect(pastHidden("[docs](https://exa", 12)).toBe(12);
  const table = "| a | b |\n|---|---|\n| 1 | 2 |\n";
  expect(pastHidden(table, 3)).toBe(table.indexOf("| 1"));
  expect(pastHidden(table, 13)).toBe(table.indexOf("| 1"));
  expect(pastHidden(table, table.indexOf("1"))).toBe(table.indexOf("1"));
  expect(pastHidden("| a | b |\n|--", 3)).toBe(3);
});
