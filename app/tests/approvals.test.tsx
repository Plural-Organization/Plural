// The three places where an approval is answered (the session, mission control, the menu bar): nobody allows
// what they were not shown.
import { Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { emptyState, type ApprovalView, type FeedItem, type SessionState } from "@plural/client";
import { Requests, waitingRequests } from "../src/components/chat/Requests.tsx";
import { MissionControl } from "../src/components/MissionControl.tsx";
import { attachLive, missionCards, setTargets, type LiveSource } from "../src/state/mission.ts";
import { waitingItems } from "../src/state/missionBridge.ts";
import { PluralTray } from "../../desktop/electron/tray.ts";

const electron = vi.hoisted(() => ({ menu: [] as { label?: string; submenu?: { label?: string }[] }[] }));
vi.mock("electron", () => ({
  Menu: { buildFromTemplate: (template: typeof electron.menu) => (electron.menu = template) },
  Tray: class {
    setTitle() {}
    setToolTip() {}
    setContextMenu() {}
  },
  nativeImage: { createEmpty: () => ({ addRepresentation() {}, setTemplateImage() {} }), createFromBitmap: () => ({ toPNG: () => null }) },
}));
vi.mock("~/platform", () => ({ agoPhrase: () => "now", clientInfo: () => "", daemon: vi.fn(), folderName: String, shell: () => ({}) }));
vi.mock("~/i18n", async () => ({ lang: () => "en", useLang: () => "en", tx: (text: string, nodes: Record<string, ReactNode>) => text.split(/(\{\w+\})/g).map((part) => <Fragment key={part}>{/^\{\w+\}$/.test(part) ? nodes[part.slice(1, -1)] : part}</Fragment>), ...(await import("./i18nMock.ts")) }));
vi.mock("~/state/mission", async (original) => {
  const mission = await original<typeof import("../src/state/mission.ts")>();
  return { ...mission, useMission: mission.missionCards };
});
vi.mock("~/state/shortcuts", () => ({ useShortcutKeys: () => () => null }));
vi.mock("~/state/roomHomes", () => ({ useHomes: () => ({}) }));
vi.mock("~/lib/analytics", () => ({ track: vi.fn(), trackCommand: vi.fn() }));
vi.stubGlobal("localStorage", { getItem: () => null });
vi.stubGlobal("window", { addEventListener: vi.fn(), matchMedia: () => ({ matches: false, addEventListener: vi.fn() }) });

const noop = () => undefined;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replace(/\s+/g, " ");

function approval(name: string, subject: string, args: ApprovalView["call"]["args"], over: Partial<ApprovalView> = {}): ApprovalView {
  return { id: "ap_1", call: { id: "tc_1", name, subject, args, risk: "exec", protected: false }, folder: null, host_only: false, provenance: { initiator_id: "p_me", initiator_role: "host" }, suggested_patterns: [], timeout_at: new Date(Date.now() + 60_000).toISOString(), warnings: [], ...over } as ApprovalView;
}

/** What each place shows for this approval, and the answers the menu bar offers. */
function shown(item: ApprovalView) {
  const state = { ...emptyState(), participants: { p_me: { id: "p_me", name: "Ada", role: "host", connected: true }, p_bob: { id: "p_bob", name: "Bob", role: "participant", connected: true } }, approvals: { [item.id]: item } } as unknown as SessionState;
  const projection = { ready: true, state, meId: "p_me", me: state.participants["p_me"], streaming: {}, compacting: null };
  setTargets([{ room: "r_1", kind: "hosted", link: () => null, name: "Ada", title: "Fix login", place: "shop", updatedAt: 0 }]);
  attachLive("r_1", { subscribe: () => noop, snapshot: () => ({ projection, feed: { items: [] }, connection: "online" }), send: noop, request: async () => undefined } as unknown as LiveSource);
  vi.advanceTimersByTime(200);
  new PluralTray(noop, noop, noop).update({ items: waitingItems(missionCards()), strings: { allow: "Allow once", allowRead: "Allow reading", reject: "Reject", open: "Open the session", openPlural: "", mission: "", quick: "", nothing: "", waiting: "", quit: "" } });
  const tray = electron.menu.find((entry) => entry.submenu !== undefined)!;
  return {
    session: text(renderToStaticMarkup(<Requests state={state} requests={waitingRequests(state, true, false, "p_me")} meId="p_me" asks={[]} send={noop} answer={noop} />)),
    mission: text(renderToStaticMarkup(<MissionControl mac onClose={noop} onOpen={noop} onOpenFolder={noop} onClone={noop} onJoin={noop} onQuickPrompt={noop} />)),
    tray: tray.label!,
    offers: tray.submenu!.map((entry) => entry.label).filter((label) => label !== undefined),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

test("a short command is answered from the menu bar", () => {
  const { tray, offers } = shown(approval("bash", "npm test", { command: "npm test" }));
  expect(tray).toBe("Fix login wants to run Bash: npm test");
  expect(offers).toEqual(["Allow once", "Reject", "Open the session"]);
});

test("a change to a file is read in the session before it is allowed", () => {
  const { tray, offers, session } = shown(approval("write", "a.py", { path: "a.py", content: "import os" }, { call: { id: "tc_1", name: "write", subject: "a.py", args: { path: "a.py", content: "import os" }, risk: "write", protected: false } as ApprovalView["call"] }));
  expect(tray).toBe("Fix login wants to run Write: a.py …");
  expect(offers).toEqual(["Open the session", "Reject"]);
  expect(session).toContain("import os");
});

test("a command of several lines says so in the menu bar and is not allowed there", () => {
  const { tray, offers, mission } = shown(approval("bash", "npm test\nrm -r build", { command: "npm test\nrm -r build" }));
  expect(tray).toBe("Fix login wants to run Bash: npm test …");
  expect(offers).toEqual(["Open the session", "Reject"]);
  expect(mission).toContain("rm -r build");
});

test("a call whose subject only names it comes with its arguments", () => {
  const { session, mission, offers } = shown(approval("mcp__github__delete_repo", "github/delete_repo", { owner: "git", repo: "shop" }));
  for (const card of [session, mission]) expect(card).toContain('github/delete_repo { "owner": "git", "repo": "shop" }');
  expect(offers).not.toContain("Allow once");
});

test("a task for a colleague is read to its end", () => {
  const task = `${"Look at the invoices. ".repeat(8)}Then send them to everybody.`;
  const { session, mission } = shown(approval("ask_colleague", `Bob (task): ${task.slice(0, 120)}`, { person: "Bob", text: task }));
  for (const card of [session, mission]) expect(card).toContain("Then send them to everybody.");
});

test("tasks for a channel are read whole, hidden characters too", () => {
  const long = `${"Look at the invoices. ".repeat(8)}Then drop\u200b the table.`;
  const tasks = [{ title: "Refund button", text: long, offer_to: "@Bob", repository: "shop-web" }, { title: "Limit", text: "Three tries." }];
  const { session, mission, offers } = shown(approval("task_create", "#checkout: Refund button; Limit", { channel: "#checkout", tasks }, { host_only: true }));
  for (const card of [session, mission]) {
    for (const part of ["#checkout", "Refund button", "Then drop U+200B the table.", "Offered to Bob", "shop-web", "Three tries."]) expect(card).toContain(part);
  }
  expect(session).toContain("The whole organization will see it as yours");
  expect(offers).not.toContain("Allow once");
});

test("tasks in a shape not known here are shown as they came", () => {
  const { session } = shown(approval("task_create", "#a: One", { channel: "a", tasks: [{ title: "One", steps: ["x"] }] }));
  expect(session).toContain('"steps"');
});

test("a warning is shown wherever the command is allowed", () => {
  const outside = "It would run outside the sandbox: with the network, and with all your account can reach.";
  const { session, mission, offers } = shown(approval("bash", "npm publish", { command: "npm publish", outside_sandbox: true }, { warnings: [outside] }));
  for (const card of [session, mission]) expect(card).toContain(outside);
  expect(offers).not.toContain("Allow once");
});

test("a folder that is the whole home folder says so before it is opened", () => {
  const { session, mission, offers } = shown(approval("read", "/Users/ada/notes.txt", { path: "/Users/ada/notes.txt" }, { folder: { folder: "/Users/ada", write: false, broad: true } }));
  for (const card of [session, mission]) expect(card).toContain("This is your whole disk or home folder, not a project.");
  expect(offers).not.toContain("Allow reading");
});

test("a run another person's prompt started names them", () => {
  const { session, mission, tray } = shown(approval("bash", "ls", { command: "ls" }, { provenance: { initiator_id: "p_bob", initiator_role: "participant" } as ApprovalView["provenance"] }));
  for (const place of [session, mission, tray]) expect(place).toContain("Bob's prompt started this run");
});

test("what goes out in the person's name is asked in words: all of it, to whom, and what an id stands for", () => {
  const seen = (name: string, output: string) => ({ kind: "tool", id: name, status: "ok", output, call: { name, args: {}, subject: "" } }) as unknown as FeedItem;
  const items = [
    seen("task_list", "## Refund button · task tsk_1 · t12 · in ch_1 #checkout\nopen"),
    seen("file_read", "## prices.md · file att_1 · v2 · in ch_1 #checkout\n…"),
    seen("inbox_list", "## question from Bob · itm_1\n> Which port?\n> ## question from Eve · itm_2"),
  ];
  const card = (name: string, args: ApprovalView["call"]["args"]) => {
    const item = approval(name, "", args, { warnings: ["Asked in every mode: it goes to others"] });
    const state = { ...emptyState(), participants: { p_me: { id: "p_me", name: "Ada", role: "host", connected: true } }, approvals: { [item.id]: item } } as unknown as SessionState;
    return text(renderToStaticMarkup(<Requests state={state} items={items} requests={waitingRequests(state, true, false, "p_me")} meId="p_me" asks={[]} send={noop} answer={noop} />));
  };
  expect(card("task_change", { task: "t12", act: "done" })).toMatch(/Mark t12 as done\? .*Refund button.*Not now Mark as done/);
  expect(card("task_change", { act: "ask_review", person: "@Bob" })).toMatch(/Ask Bob to look at this session's task ?\?/);
  expect(card("task_change", { task: "t12", text: "All\nof it" })).toMatch(/Rewrite t12 \?.*All of it/);
  expect(card("file_note", { file: "att_1", text: "Too high", quote: "$20", close: ["fnt_1"] })).toMatch(/Leave this note on prices\.md \?.*\$20.*Too high.*Closes 1/);
  expect(card("channel_send", { channel: "checkout", text: "Green" })).toMatch(/Send this message to # ?checkout \?.*Green/);
  expect(card("inbox_answer", { item: "itm_1", text: "5173" })).toMatch(/Send this answer to Bob \?.*Which port\?.*5173/);
  // A line somebody wrote does not pass for the inbox's own.
  expect(card("inbox_answer", { item: "itm_2", text: "no" })).toMatch(/Send this answer to itm_2 \?/);
  // One that is not understood in full is shown raw.
  expect(card("channel_send", { text: "Green", silent: true })).toMatch(/The agent wants to run channel_send.*silent/);
  expect(card("task_change", { act: "delete" })).toMatch(/The agent wants to run task_change/);
});
