import { expect, test } from "vitest";
import type { FeedItem } from "@plural/client";
import { canvasDocs, docLabels, docTitle, fileName, openedElsewhere, withDocTab } from "../src/lib/canvas";

const code = (lines: number) => Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join("\n");
const reply = (text: string, streaming = false): FeedItem => ({ kind: "assistant", id: "m1", text, streaming });

test("a long code block opens in the canvas and a short one stays in the feed", () => {
  const docs = canvasDocs([reply(`Short:\n\`\`\`sh\nls\n\`\`\`\nLong:\n\`\`\`ts\n${code(14)}\n\`\`\``)]);
  expect(docs).toEqual([{ id: "m1:1", title: "ts", kind: "code", lang: "ts", text: code(14), live: false, auto: true }]);
});

test("a code block that is still streaming is live", () => {
  const [doc] = canvasDocs([reply(`\`\`\`py\n${code(13)}`, true)]);
  expect(doc).toMatchObject({ id: "m1:0", live: true });
});

test("a long reply with headings is one document named by its first heading", () => {
  const text = `# Release plan\n\n${"Some words. ".repeat(340)}\n\n## Risks\n\n\`\`\`ts\n${code(20)}\n\`\`\``;
  const docs = canvasDocs([reply(text)]);
  expect(docs).toHaveLength(1);
  expect(docs[0]).toMatchObject({ id: "m1", title: "Release plan", kind: "text" });
  expect(fileName(docs[0]!)).toBe("release-plan.md");
  expect(fileName({ ...docs[0]!, title: "Release 1.2 / notes" })).toBe("release-1-2-notes.md");
});

test("a written file opens under its path", () => {
  const tool: FeedItem = {
    kind: "tool",
    id: "t1",
    call: { id: "c1", name: "write", subject: "src/app.ts", risk: "write", args: { path: "src/app.ts", content: "export {};" } },
    status: "ok",
    output: "",
    diff: null,
    live: "",
  };
  const [doc] = canvasDocs([tool]);
  expect(doc).toMatchObject({ id: "t1", title: "src/app.ts", kind: "code", lang: "ts" });
  expect(fileName({ ...doc!, path: "Makefile" })).toBe("Makefile");
  expect(canvasDocs([{ ...tool, status: "failed" }])).toEqual([]);
  expect(fileName(doc!)).toBe("app.ts");
});

test("a comment in a code block is not taken for the title", () => {
  expect(docTitle("```sh\n# install\n```\n## Setup\ntext")).toBe("Setup");
});

test("an answer stays in the chat, even a titled one with a list; only a long one in sections is a document", () => {
  const paragraph = "Такие слова помогают справиться со смущением и снижают важность разговора. ".repeat(3);
  const answer = `**Репы (pull):**\n\n${paragraph}\n\n- one\n- two\n\n${paragraph}\n\n**С чего начать:**\n\n1. ${paragraph}\n2. ${paragraph}`;
  expect(canvasDocs([reply(answer)])).toEqual([]);
  expect(canvasDocs([reply(`## One\n\n${paragraph}\n\n## Two\n\n${paragraph}`)])).toEqual([]);
  const long = `## One\n\n${paragraph.repeat(9)}\n\n## Two\n\n${paragraph.repeat(9)}`;
  expect(canvasDocs([reply(long)])).toMatchObject([{ id: "m1", kind: "text", title: "One" }]);
});

test("a finished edit opens as a diff that waits for a click", () => {
  const edit: FeedItem = {
    kind: "tool",
    id: "t2",
    call: { id: "c2", name: "edit", subject: "src/app.ts", risk: "write", args: { path: "src/app.ts" } },
    status: "ok",
    output: "",
    diff: "@@ -1 +1 @@\n-a\n+b\n",
    live: "",
  };
  expect(canvasDocs([edit])).toEqual([expect.objectContaining({ id: "t2", kind: "diff", title: "src/app.ts", auto: false })]);
});

test("a document opens in a tab once, and a newer writing of a file takes the tab of the older one", () => {
  const file = (id: string, path: string) => ({ id, title: path, kind: "text" as const, text: "", live: false, auto: false, path });
  const docs = [file("a", "docs/plan.md"), file("b", "src/plan.md"), file("c", "docs/plan.md")];
  const tabs = withDocTab(withDocTab(withDocTab([], "a", docs), "b", docs), "a", docs);
  expect(tabs).toEqual(["a", "b"]);
  expect(withDocTab(tabs, "c", docs)).toEqual(["c", "b"]);
  expect(docLabels(docs.slice(0, 2))).toEqual(["docs/plan.md", "src/plan.md"]);
  expect(docLabels(docs.slice(0, 1))).toEqual(["plan.md"]);
});

test("a bare name means the file outside the folder that the agent opened last under it", () => {
  const read = (path: string): FeedItem => ({ kind: "tool", id: path, call: { name: "read", subject: path, args: { path } }, status: "ok" }) as unknown as FeedItem;
  const items = [read("/Users/me/Old/notes.md"), read("/Users/me/Documents/notes.md"), read("src/plan.md"), read("../Other/plan.md")];
  expect(openedElsewhere(items, "notes.md")).toBe("/Users/me/Documents/notes.md");
  expect(openedElsewhere(items, "./plan.md")).toBe("../Other/plan.md");
  expect(openedElsewhere(items, "otes.md")).toBeNull();
  expect(openedElsewhere(items, "/Users/me/Documents/notes.md")).toBeNull();
});
