// The files of a task (ADR 0057): how each opens, what an agent is given of them, and who may take one off.
import type { TeamTask, TeamTaskFile } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { ChatPeople } from "../src/components/hub/ChannelChat.tsx";
import { PendingFiles, TaskFiles } from "../src/components/hub/tasks/TaskFiles.tsx";
import { forAgent, frameDocument, TEXT_BUDGET, viewOf } from "../src/lib/taskFiles.ts";

vi.mock("~/platform", () => ({ reason: String, folderName: (path: string) => path, shell: () => ({ kind: "desktop", can: {} }) }));
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])), lang: () => "en" }));

const bytes = (text: string) => new TextEncoder().encode(text);
const held = (id: string, name: string, given: Partial<TeamTaskFile> = {}): TeamTaskFile => ({ file: { id, channel_id: "ch_1", kind: "file", name, mime: "text/plain", size: 2048 }, added_by: "a_bob", made_by: "person", added_at: "2026-12-24T08:00:00Z", ...given }) as TeamTaskFile;
const people: ChatPeople = { me: "a_me", members: [{ account_id: "a_me", name: "Me" }, { account_id: "a_bob", name: "Bob" }] as unknown as ChatPeople["members"], profiles: {}, manages: false, onEditProfile: () => undefined };
const shown = (files: TeamTaskFile[], given: Partial<TeamTask> = {}, editable = true) => renderToStaticMarkup(<TaskFiles task={{ id: "tsk_1", channel_id: "ch_1", created_by: "a_bob", files, ...given } as TeamTask} people={people} editable={editable} onChange={() => undefined} />);

test("a file opens by what it is, and the rest is only downloaded", () => {
  expect(viewOf("shot.png", "image/png")).toBe("image");
  expect(viewOf("report.html", "application/octet-stream")).toBe("page");
  expect(viewOf("notes.md", "")).toBe("markdown");
  expect(viewOf("crash.log", "application/octet-stream")).toBe("text");
  // A drawing may hold scripts, so its source is shown and not the drawing.
  expect(viewOf("logo.svg", "image/svg+xml")).toBe("text");
  expect(viewOf("data.zip", "application/zip")).toBe("none");
});

test("a page's policy stands before anything of the page", () => {
  const html = frameDocument("<script>fetch('https://x.example')</script>");
  expect(html.indexOf("default-src 'none'")).toBeGreaterThan(0);
  expect(html.indexOf("default-src 'none'")).toBeLessThan(html.indexOf("fetch("));
  // It is in a frame of its own under the same policy, so it cannot go to another address, nor close that frame.
  expect(html).toMatch(/<iframe sandbox="allow-scripts allow-forms" srcdoc="[^"]*"><\/iframe>$/);
  expect(frameDocument('"></iframe><script>out()</script>')).toContain('&quot;></iframe><script>out()</script>"></iframe>');
});

test("the agent gets what it can read, within a budget, and the rest is named", () => {
  const big = new Uint8Array(TEXT_BUDGET - 10).fill(97);
  const files = [
    { name: "a.log", data: big },
    { name: "b.log", data: bytes("more than ten bytes") },
    { name: ".env", data: bytes("A=1") },
    { name: "x.zip", data: new Uint8Array([80, 75, 3, 4, 0, 0]) },
    { name: "c.txt", data: bytes("short") },
  ];
  const { given, left } = forAgent(files);
  expect(given.map((file) => file.name)).toEqual(["a.log", "c.txt"]);
  expect(left).toEqual(["b.log", ".env", "x.zip"]);
});

test("a file says who added it and whether an agent made it, and hides nothing in its name", () => {
  const html = shown([held("att_1", "fdp\u202Eexe.pdf"), held("att_2", "report.html", { made_by: "agent" })]);
  expect(html).toContain("U+202E");
  expect(html).toContain("Bob · 2 KB");
  expect(html).toContain("Made by Bob&#x27;s agent");
});

test("a file is taken off by who added it, the author or an admin", () => {
  const file = held("att_1", "a.log");
  expect(shown([file])).not.toContain("Remove a.log");
  expect(shown([file], { created_by: "a_me" })).toContain("Remove a.log");
  expect(shown([held("att_1", "a.log", { added_by: "a_me" })])).toContain("Remove a.log");
  expect(shown([file], { created_by: "a_me" }, false)).not.toContain("Remove a.log");
  expect(shown([], {}, false)).toBe("");
});

test("no more than ten files are picked", () => {
  const items = Array.from({ length: 10 }, (_, at) => ({ key: String(at), size: 1, preview: null, file: { kind: "file" as const, name: `f${at}`, mime: "text/plain", data: "" } }));
  expect(renderToStaticMarkup(<PendingFiles items={items} busy={false} onFiles={() => undefined} onRemove={() => undefined} />)).toMatch(/<button[^>]*disabled[^>]*>.*Attach files/);
});
