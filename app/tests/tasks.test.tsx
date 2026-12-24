// A channel's tasks (ADR 0057): where each is listed, what a person is offered to do with it, and that what they
// take is shown whole.
import type { TeamTask, TeamTaskPage } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { ChatPeople } from "../src/components/hub/ChannelChat.tsx";
import { Room } from "../src/components/hub/tasks/parts.tsx";
import { TaskText } from "../src/components/hub/tasks/TaskDialog.tsx";
import { NowList, TaskRow, type TaskHost } from "../src/components/hub/tasks/TasksTab.tsx";
import { baseOf, hasWords, lengthOf, likelyFolder, may, repoId, repoName, sectionsOf, shownText } from "../src/lib/tasks.ts";
import { pagesOf } from "../src/state/tasks.ts";

vi.mock("~/platform", () => ({ reason: String, folderName: (path: string) => path.split("/").pop(), shell: () => ({ kind: "desktop", can: {} }) }));
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])), lang: () => "en" }));

const task = (id: string, given: Partial<TeamTask> = {}): TeamTask =>
  ({ id, organization_id: "org_1", channel_id: "ch_1", number: 7, title: `Title ${id}`, text: "", text_version: 1, repo: "github.com/acme/shop", state: "open", shelf: "now", created_by: "a_bob", text_by: "a_bob", written_by: "person", offered_to: null, offered_by: null, taken_by: null, after: [], waits_for: [], room_id: null, branch: null, pull_request: null, archived_at: null, created_at: "2026-12-24T08:00:00Z", updated_at: "2026-12-24T08:00:00Z", updated_by: "a_bob", ...given }) as TeamTask;

const people: ChatPeople = { me: "a_me", members: [{ account_id: "a_me", name: "Me" }, { account_id: "a_bob", name: "Bob" }] as unknown as ChatPeople["members"], profiles: {}, manages: false, onEditProfile: () => undefined };
const host = (given: Partial<TaskHost> = {}): TaskHost => ({ take: async () => true, prepare: null, read: null, folders: [], pickFolder: async () => null, sessionOf: () => null, onProject: () => undefined, ...given });
const row = (item: TeamTask, given: Partial<TaskHost> = {}) => renderToStaticMarkup(<TaskRow task={item} people={people} host={host(given)} titleOf={(id) => (id === "first" ? "The first one" : undefined)} onOpen={() => undefined} />);

test("each task is listed once, under what matters about it to this person", () => {
  const found = sectionsOf([task("offered", { offered_to: "a_me", offered_by: "a_bob" }), task("theirs", { offered_to: "a_bob" }), task("bobs", { state: "taken", taken_by: "a_bob" }), task("mine", { state: "taken", taken_by: "a_me" }), task("review", { state: "review" }), task("asked", { state: "review", taken_by: "a_bob", reviewer: "a_me" }), task("idea", { state: "proposed" })], "a_me");
  const ids = Object.fromEntries(Object.entries(found).map(([name, list]) => [name, (list as TeamTask[]).map((item) => item.id)]));
  expect(ids).toEqual({ offered: ["offered"], working: ["mine", "bobs"], next: ["theirs"], asked: ["asked"], review: ["review"], proposed: ["idea"] });
});

test("a section with nothing in it is not shown", () => {
  const html = renderToStaticMarkup(<NowList tasks={[task("one")]} me="a_me" row={(item) => <li key={item.id}>{item.title}</li>} />);
  expect(html).toContain("Up next");
  expect(html).not.toContain("In progress");
});

test("only what the hub would do is offered", () => {
  const mine = task("mine", { state: "taken", taken_by: "a_me" });
  const bobs = task("bobs", { state: "taken", taken_by: "a_bob" });
  expect(may("take", task("free"), "a_me", false)).toBe(true);
  expect(may("take", task("waits", { waits_for: ["first"] }), "a_me", false)).toBe(false);
  expect(may("take", task("idea", { state: "proposed" }), "a_me", false)).toBe(false);
  expect(may("take", bobs, "a_me", true)).toBe(false);
  expect(may("give_back", mine, "a_me", false)).toBe(true);
  expect(may("give_back", bobs, "a_me", false)).toBe(false);
  expect(may("give_back", bobs, "a_me", true)).toBe(true);
  expect(may("decline", task("offered", { offered_to: "a_me" }), "a_me", false)).toBe(true);
  expect(may("decline", task("offered", { offered_to: "a_bob" }), "a_me", true)).toBe(false);
  const sent = task("sent", { state: "review", taken_by: "a_bob", reviewer: "a_me" });
  expect([may("reviewed", sent, "a_me", false), may("ask_review", sent, "a_me", true)]).toEqual([true, false]);
  expect([may("reviewed", sent, "a_bob", true), may("ask_review", sent, "a_bob", false)]).toEqual([false, true]);
  expect(may("drop", task("bobs"), "a_me", false)).toBe(false);
  expect(may("drop", task("bobs"), "a_bob", false)).toBe(true);
  expect(may("reopen", task("done", { state: "done" }), "a_me", false)).toBe(true);
  // From the archive a task is first brought back.
  const archived = task("old", { archived_at: "2026-12-24T08:00:00Z" });
  expect((["take", "move", "drop", "done", "archive"] as const).filter((verb) => may(verb, archived, "a_bob", true))).toEqual([]);
  expect(may("restore", archived, "a_me", false)).toBe(true);
});

test("a row says who added the task, and through which assistant", () => {
  expect(row(task("own"))).toContain("Bob added it ");
  expect(row(task("agent", { written_by: "agent" }))).toContain("Bob added it with an agent");
  expect(row(task("claude", { written_by: "agent", via: "Claude" }))).toContain("Bob added it from Claude");
});

test("what an event suggested says what happened, and anybody may say it is not needed", () => {
  const trigger = { kind: "check" as const, url: "https://github.com/acme/shop/actions/runs/1", label: "Tests", by: null, outside: false };
  const failed = task("red", { state: "proposed", written_by: "agent", trigger });
  const answered = (item: TeamTask) => renderToStaticMarkup(<TaskRow task={item} people={people} host={host()} titleOf={() => undefined} onOpen={() => undefined} onAnswer={() => undefined} />);
  const html = answered(failed);
  expect(html).toContain("The check “Tests” failed ");
  expect(html).not.toContain("Bob");
  expect(html).toContain(">Not needed</button>");
  expect(html).toContain(">Accept</button>");
  expect(answered(task("new", { state: "proposed", trigger: { ...trigger, kind: "issue", label: "#128", by: "marat-k" } }))).toContain("Issue #128 by marat-k, ");
  // A colleague's agent wrote this one: only they and an admin may drop it.
  expect(answered(task("idea", { state: "proposed", written_by: "agent" }))).not.toContain(">Not needed</button>");
  // In a channel nobody can write in there is nothing to press.
  expect(row(failed)).not.toContain("</button><button");
  // Once accepted it is a task like others.
  expect(may("drop", { ...failed, state: "open" }, "a_me", false)).toBe(false);
});

test("a row offers to take a free task, and says what one that waits is waiting for", () => {
  expect(row(task("free"))).toContain(">Take</button>");
  const waits = row(task("second", { waits_for: ["first"] }));
  expect(waits).toContain("Can be taken after “The first one”");
  expect(waits).not.toContain(">Take</button>");
  // Where no session can start there is nothing to press.
  expect(row(task("free"), { take: null })).not.toContain(">Take</button>");
});

test("one's own task at work says what its agent does, and opens its session", () => {
  const html = row(task("mine", { state: "taken", taken_by: "a_me" }), { sessionOf: () => ({ open: () => undefined, state: "waiting" }) });
  expect(html).toContain("Your agent is waiting for you");
  expect(html).toContain(">Open</button>");
  expect(html).not.toContain(">Take</button>");
});

test("a character that is not seen shows as its code", () => {
  expect(shownText("pay\u200b now\u202egnp")).toEqual([{ text: "pay", hidden: false }, { text: "U+200B", hidden: true }, { text: " now", hidden: false }, { text: "U+202E", hidden: true }, { text: "gnp", hidden: false }]);
  // Letters made for hiding a text in another one.
  expect(shownText("\u{e0041}")).toEqual([{ text: "U+E0041", hidden: true }]);
  expect(shownText("a\u3164b").some((piece) => piece.hidden)).toBe(true);
  // A selector after nothing it could change, and a run of them, carry a message, not a picture.
  expect(shownText("a\ufe0f\ufe0f\ufe0f").filter((piece) => piece.hidden)).toHaveLength(2);
  expect(renderToStaticMarkup(<TaskText text={"a\u2066b"} />)).toContain("U+2066");
});

test("lines, tabs, languages and emoji are left as they are", () => {
  for (const text of ["one\n\ttwo\r\nthree", "Қазақша, 中文, عربي", "👩‍💻 ❤️ 👍🏽 ok"]) expect(shownText(text)).toEqual([{ text: text.replace(/\r\n/g, "\n"), hidden: false }]);
});

test("a repository is known by any address people have for it", () => {
  for (const typed of ["https://github.com/Acme/Shop.git", "git@github.com:acme/shop.git", "ssh://git@github.com/acme/shop", "github.com/acme/shop/", "acme/shop", " https://user@github.com/acme/shop?tab=readme "]) expect(repoId(typed)).toBe("github.com/acme/shop");
  expect(repoId("https://git.acme.dev:8443/team/sub/shop")).toBe("git.acme.dev:8443/team/sub/shop");
  for (const typed of ["", "shop", "/home/me/shop", "~/shop", "not a repo", "file:///home/me/shop"]) expect(repoId(typed)).toBeNull();
  expect(repoId("github.com/acme/.github")).toBe("github.com/acme/.github");
  expect(repoId("github.com/acme/..")).toBeNull();
  expect(repoName("github.com/acme/shop")).toBe("shop");
});

test("a long address that is not one is refused at once", () => {
  const start = performance.now();
  expect(repoId(`a.b/${"--/".repeat(90)}!`)).toBeNull();
  expect(performance.now() - start).toBeLessThan(500);
});

test("the clone used last is offered first, then a folder called as the repository", () => {
  expect(likelyFolder("github.com/acme/shop", "/work/other", ["/work/shop"])).toBe("/work/other");
  expect(likelyFolder("github.com/acme/shop", undefined, ["/work/api", "/work/Shop"])).toBe("/work/Shop");
  expect(likelyFolder("github.com/acme/shop", undefined, ["/work/api"])).toBeNull();
  expect(baseOf([{ id: "github.com/acme/shop", base: "dev" }], "github.com/acme/shop")).toBe("dev");
});

test("a list asked for again brings back as much of it as was on screen", async () => {
  const counts = { now: 0, later: 5, done: 0, archived: 0, waiting_for_me: 0 };
  const pages: Record<string, TeamTaskPage> = { "": { items: [task("5"), task("4")], counts, next_cursor: "4" }, "4": { items: [task("3"), task("2")], counts, next_cursor: "2" }, "2": { items: [task("1")], counts, next_cursor: null } };
  const ask = vi.fn(async (cursor: string | undefined) => pages[cursor ?? ""]!);
  expect(await pagesOf(ask, 3)).toMatchObject({ items: [{ id: "5" }, { id: "4" }, { id: "3" }, { id: "2" }], next: "2" });
  expect(ask).toHaveBeenCalledTimes(2);
  expect((await pagesOf(ask, 100)).next).toBeNull();
});

test("a title needs something that can be seen", () => {
  expect(["Refunds", "x", "7", "?", "修", "👩‍💻"].map(hasWords)).toEqual([true, true, true, true, true, true]);
  expect(["", "  \n", "\u200b", " \u2060 ", "\u3164", "\ufeff"].map(hasWords)).toEqual([false, false, false, false, false, false]);
  // One that got in from elsewhere still has something to press.
  expect(row(task("blank", { title: "\u200b" }))).toContain("U+200B");
});

test("what does not fit is said, never cut", () => {
  // As the hub counts: one emoji is one character, and spaces around are not sent.
  expect(lengthOf("  💥💥 ")).toBe(2);
  const room = (length: number) => renderToStaticMarkup(<Room id="r" text={"💥".repeat(length)} limit={200} />);
  expect(room(180)).toBe("");
  expect(room(200)).toContain("200 of 200");
  expect(room(200)).not.toContain("alert");
  expect(room(203)).toContain("Too long by 3 ");
});
