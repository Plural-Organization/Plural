// The files of a channel (ADR 0062): what is read from an agent's calls, links in text, places of notes, and the screens.
import type { ChannelFile } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { enterPicks } from "../src/components/chat/Composer.tsx";
import { sourceText } from "../src/components/hub/files/FilesTab.tsx";
import { sessionChannel } from "../src/components/hub/files/SessionFiles.tsx";
import { Segmented } from "../src/components/ui/segmented.tsx";
import { AskedFileCard, FileLinkButton, SentFile, TeamFilesContext } from "../src/components/hub/files/parts.tsx";
import { chatParts } from "../src/lib/chatText.ts";
import { askedFile, fileCompletions, fileLink, findQuote, fixPrompt, linkedParts, namedFiles, openedFiles, savedTo } from "../src/lib/files.ts";
import { wordsOf } from "../src/lib/stickers.ts";
import { placeOf } from "../src/lib/viewHistory.ts";

vi.mock("~/platform", () => ({ reason: String, folderName: (path: string) => path, shell: () => ({ kind: "desktop", can: {} }) }));
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])), lang: () => "en" }));

const file = (given: Partial<ChannelFile> = {}): ChannelFile => ({ id: "att_1", organization_id: "org_1", channel_id: "ch_1", file: { id: "att_2", channel_id: "ch_1", kind: "file", name: "plan [v2].md", mime: "text/markdown", size: 10 }, version: 2, made_by: "agent", source: { kind: "chat" }, created_by: "a_me", created_at: "2026-12-24T08:00:00Z", updated_by: "a_me", updated_at: "2026-12-24T08:00:00Z", open_notes: 2, ...given }) as ChannelFile;
const heading = (version: number, id = "att_1") => `## plan.md · file ${id} · v${version} · in ch_1 #checkout\nText of the file`;

test("a file's link survives its name and is a part of a message", () => {
  const link = fileLink("att_1", "plan [v2].md");
  expect(link).toBe("[plan  v2 .md](plural-attachment:att_1)");
  expect(chatParts(`See ${link}, **now**`)).toEqual([{ kind: "text", text: "See " }, { kind: "file", text: "plan  v2 .md", id: "att_1" }, { kind: "text", text: ", " }, { kind: "bold", text: "now" }]);
  expect(chatParts("`[a](plural-attachment:att_1)`")).toEqual([{ kind: "code", text: "[a](plural-attachment:att_1)" }]);
  expect(chatParts("[a](javascript:alert)")).toEqual([{ kind: "text", text: "[a](javascript:alert)" }]);
  expect(wordsOf("See [plan.md](plural-attachment:att_1)")).toBe("See plan.md");
});

test("what is sent is taken only when all of it is understood", () => {
  expect(askedFile({ name: "file_send", subject: "plan.md", args: { path: "out/plan.md", channel: "#checkout" } })).toEqual({ path: "out/plan.md", edits: null, channel: "checkout", file: null, answers: 0 });
  expect(askedFile({ name: "file_send", subject: "plan.md", args: { path: "p", file: "plural-attachment:att_1", answers: ["n1", "n2"] } })).toMatchObject({ file: "att_1", answers: 2 });
  expect(askedFile({ name: "file_send", subject: "plan.md", args: { path: "p", also: "x" } })).toBeNull();
  expect(askedFile({ name: "file_send", subject: "plan.md", args: {} })).toBeNull();
  expect(askedFile({ name: "bash", subject: "", args: { path: "p" } })).toBeNull();
});

test("the version an agent knows is the last one it read, saved or sent", () => {
  expect(namedFiles(heading(3))).toEqual([{ id: "att_1", name: "plan.md", version: 3, channelId: "ch_1", channel: "checkout" }]);
  const calls = [{ name: "file_read", output: heading(1) }, { name: "file_read", output: heading(1, "att_9") }, { name: "file_send", output: heading(2) }, { name: "file_list", output: heading(5) }];
  expect(openedFiles(calls).map((item) => [item.id, item.version])).toEqual([["att_1", 2], ["att_9", 1]]);
});

test("a note's words are found whatever the spaces between them", () => {
  const text = "One\n two  three";
  expect(text.slice(...findQuote(text, "two three")!)).toBe("two  three");
  expect(text.slice(...findQuote(text, "One two")!)).toBe("One\n two");
  expect(findQuote(text, "four")).toBeNull();
  expect(findQuote(text, " ")).toBeNull();
});

test("a file is offered after an at sign and goes in as a link", () => {
  const files = [{ id: "att_1", name: "plan.md" }, { id: "att_2", name: "shot.png" }];
  expect(fileCompletions("look at @pl", files)).toEqual([{ id: "att_1", name: "plan.md", insert: "look at [plan.md](plural-attachment:att_1) " }]);
  expect(fileCompletions("mail@pl", files)).toEqual([]);
});

test("the agent is told to answer the notes only where there are some", () => {
  expect(fixPrompt(file(), "checkout", "shorter")).toContain("the notes you answered");
  expect(fixPrompt(file(), "checkout", "shorter")).toContain("Also: shorter");
  const plain = fixPrompt(file({ open_notes: 0 }), "checkout", "shorter");
  expect(plain).not.toContain("notes");
  expect(plain).toContain("What to change: shorter");
});

test("a file's place is one of its own", () => {
  const place = (chat: Parameters<typeof placeOf>[0]["chat"]) => placeOf({ org: "o", settings: null, mission: false, chat, session: null });
  expect(place({ channel: "c", topic: null, files: true, file: "att_1" })).toEqual({ org: "o", kind: "chat", channel: "c", topic: null, files: true, file: "att_1" });
  expect(place({ channel: "c", topic: null })).toEqual({ org: "o", kind: "chat", channel: "c", topic: null });
});

test("files say where they came from, and lead there only where there is a way", () => {
  expect(sourceText(file())).toBe("from the chat");
  expect(sourceText(file({ source: { kind: "task", id: "tsk_1", title: "Refund" } as ChannelFile["source"] }))).toBe("from the task “Refund”");
  const sent = namedFiles(heading(2))[0]!;
  expect(renderToStaticMarkup(<SentFile file={sent} />)).not.toContain("<button");
  const inside = renderToStaticMarkup(<TeamFilesContext value={{ open: () => undefined, at: 0, channelOf: () => null, taskOf: () => null }}><SentFile file={sent} /><FileLinkButton id="att_1" name="📎 a.md" /></TeamFilesContext>);
  expect(inside.match(/<button/g)).toHaveLength(2);
  expect(inside).not.toContain("📎");
  expect(renderToStaticMarkup(<AskedFileCard asked={{ path: "out/plan.md", edits: null, channel: null, file: "att_1", answers: 2 }} onLook={null} />)).toContain("Closes notes: 2");
});

test("a prompt's links to files are cut out and the rest stays as written", () => {
  expect(linkedParts("Fix [plan.md](plural-attachment:att_1) in **#checkout**")).toEqual(["Fix ", { id: "att_1", name: "plan.md" }, " in **#checkout**"]);
  expect(linkedParts("no links")).toEqual(["no links"]);
});

test("saving a file is said in words only when all of the call is understood", () => {
  expect(savedTo({ name: "file_save", args: { file: "att_1", path: "plan.md" } })).toBe("plan.md");
  expect(savedTo({ name: "file_save", args: { file: "att_1", path: "plan.md", force: true } })).toBeNull();
  expect(savedTo({ name: "write", args: { file: "att_1", path: "plan.md" } })).toBeNull();
});

test("Enter takes the marked file wherever it stands in the text, and sends a command that has its words", () => {
  expect(enterPicks("look at @pl", false)).toBe(true);
  expect(enterPicks("/mod", true)).toBe(true);
  expect(enterPicks("/model fast", true)).toBe(false);
});

test("a private session of a task names the files of the task's channel", () => {
  const opened = namedFiles(heading(1));
  expect(sessionChannel("ch_shown", "ch_task", opened)).toBe("ch_shown");
  expect(sessionChannel(null, "ch_task", opened)).toBe("ch_task");
  expect(sessionChannel(null, null, opened)).toBe("ch_1");
  expect(sessionChannel(null, null, [])).toBeNull();
});

test("a count stands in the choice it belongs to", () => {
  const html = renderToStaticMarkup(<Segmented label="Shown" value="files" onChange={() => undefined} options={[{ id: "tasks", label: "Tasks", count: { value: 2, title: "Offered" } }, { id: "files", label: "Files", count: { value: 0, title: "None" } }]} />);
  expect(html).toMatch(/Tasks<span[^>]*title="Offered"[^>]*>2<\/span><\/button>/);
  expect(html).not.toContain("None");
});

test("edits to a team's text are shown before they go, or the call is shown as it is", () => {
  const asked = (args: Record<string, unknown>) => askedFile({ name: "file_send", subject: "plan.md", args: { file: "att_1", ...args } });
  const edited = asked({ edits: [{ old: "10 January", new: "20 January\nfor all\u202e" }, { old: "a", new: "", replace_all: true }] })!;
  expect(edited).toMatchObject({ path: "plan.md", edits: [{ old: "10 January", new: "20 January\nfor all\u202e", everywhere: false }, { old: "a", new: "", everywhere: true }] });
  const html = renderToStaticMarkup(<AskedFileCard asked={edited} onLook={null} />);
  for (const shown of ["10 January", "20 January", "for all", "U+202E", "everywhere"]) expect(html).toContain(shown);
  expect(asked({ edits: [{ old: "a", new: "b", why: "x" }] })).toBeNull();
  expect(asked({ path: "plan.md", edits: [{ old: "a", new: "b" }] })).toBeNull();
  expect(asked({ edits: [] })).toBeNull();
});
