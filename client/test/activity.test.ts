import { expect, test } from "vitest";
import { emptyFeed, type Feed, type FeedItem } from "../src/feed";
import { Projection } from "../src/projection";
import type { SessionState } from "../src/protocol";
import { activity } from "../src/activity";

const call = { id: "c1", name: "bash", subject: "npm test", args: {}, risk: "exec" };

function projection(state: Partial<SessionState>, meRole: "host" | "participant" = "host"): Projection {
  const view = new Projection();
  view.meId = "p_me";
  view.state = {
    ...view.state,
    participants: { p_me: { id: "p_me", name: "me", role: meRole, connected: true, sealed: false } },
    ...state,
  } as SessionState;
  return view;
}

const running = { id: "r1" } as unknown as SessionState["run"];
const feedOf = (...items: FeedItem[]): Feed => ({ ...emptyFeed(), items });

test("nothing shows while the agent is idle", () => {
  expect(activity(projection({}), emptyFeed())).toBeNull();
});

test("an approval asks the host and tells the others who decides", () => {
  const approvals = { a1: { id: "a1", call } } as unknown as SessionState["approvals"];
  expect(activity(projection({ run: running, approvals }), emptyFeed())).toMatchObject({ kind: "approval", text: "Asks your permission" });
  expect(activity(projection({ run: running, approvals }, "participant"), emptyFeed())?.text).toBe("Waits for the host's permission");
});

test("a running tool and a streaming reply name what the agent does", () => {
  const tool: FeedItem = { kind: "tool", id: "t1", call: call as never, status: "running", output: "", diff: null, live: "" };
  expect(activity(projection({ run: running }), feedOf(tool))?.text).toBe("Running a command");
  const reply: FeedItem = { kind: "assistant", id: "m1", text: "Hi", streaming: true };
  expect(activity(projection({ run: running }), feedOf(reply))?.kind).toBe("writing");
  expect(activity(projection({ run: running }), emptyFeed())?.text).toBe("Thinking");
});

test("waiting for a teammate's agent or another session is said so", () => {
  const wait = (name: string, args: Record<string, unknown>): FeedItem => ({ kind: "tool", id: "t2", call: { ...call, name, args } as never, status: "running", output: "", diff: null, live: "" });
  expect(activity(projection({ run: running }), feedOf(wait("teammate", { person: "Alia" })))?.text).toBe("Waiting for Alia's agent");
  expect(activity(projection({ run: running }), feedOf(wait("ask_session", { session: "docs" })))?.text).toBe("Waiting for docs");
});

test("the browser's tools are named in words, not by their names", () => {
  const tool = (name: string): FeedItem => ({ kind: "tool", id: "t3", call: { ...call, name } as never, status: "running", output: "", diff: null, live: "" });
  expect(activity(projection({ run: running }), feedOf(tool("browser_open")))?.text).toBe("Opening a page");
  expect(activity(projection({ run: running }), feedOf(tool("browser_look")))?.text).toBe("Looking at the page");
  expect(activity(projection({ run: running }), feedOf(tool("browser_act")))?.text).toBe("Using the page");
  expect(activity(projection({ run: running }), feedOf(tool("tool_search")))?.text).toBe("Looking for tools");
});
