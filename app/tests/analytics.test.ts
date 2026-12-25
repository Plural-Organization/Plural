// What the page counts, and that nothing of a call or a command itself goes with it.
import { createHub, type Projection } from "@plural/client";
import { beforeEach, describe, expect, test, vi } from "vitest";

const sent: { name: string; properties: unknown }[] = [];
vi.mock("~/platform", () => ({
  shell: () => ({ kind: "browser", track: (name: string, properties: unknown) => sent.push({ name, properties }) }),
}));

const { track, trackCommand, trackTeam } = await import("../src/lib/analytics.ts");
const { TEAM_ACTIONS, validate } = await import("../src/lib/analytics-schema.ts");
const { RunClock } = await import("../src/lib/runClock.ts");
const { teamAction } = await import("../src/lib/teamActions.ts");

beforeEach(() => void (sent.length = 0));

const projection = (role = "host") =>
  ({
    me: { role },
    state: { agent: "Claude Code · /Users/me/opus", permission_mode: "accept_edits", participants: { a: { connected: true }, b: { connected: true }, c: { connected: false } } },
  }) as unknown as Projection;

test("the browser page sends through its shell, not only the desktop app", () => {
  track("app_active");
  expect(sent.map((event) => event.name)).toEqual(["app_active"]);
});

test("a command is told by its kind and fixed choices only", () => {
  trackCommand({ type: "prompt.submit", text: "secret", attachments: ["secret-id"] }, projection());
  trackCommand({ type: "chat.send", text: "secret" }, projection("participant"));
  trackCommand({ type: "approval.respond", approval_id: "secret", decision: "always" }, projection());
  trackCommand({ type: "session.set_permission_mode", mode: "plan" }, projection());
  trackCommand({ type: "join.decide", request_id: "secret", decision: "viewer" }, projection());
  trackCommand({ type: "presence.typing", typing: true } as never, projection());
  expect(sent).toEqual([
    { name: "prompt_sent", properties: { role: "host", people: 2, files: 1, model_family: "claude", mode: "accept_edits" } },
    { name: "session_action", properties: { action: "chat_sent", role: "participant" } },
    { name: "approval_answered", properties: { decision: "always", role: "host" } },
    { name: "mode_changed", properties: { mode: "plan" } },
    { name: "session_action", properties: { action: "guest_admitted", role: "host" } },
  ]);
  for (const { name, properties } of sent) expect(validate(name, properties)).not.toBeNull();
  expect(JSON.stringify(sent)).not.toContain("secret");
});

describe("what a person does in an organization", () => {
  test("is read from the calls the hub client really makes", async () => {
    const found: unknown[] = [];
    const hub = createHub({
      send: async (request) => {
        found.push(teamAction(request));
        return { status: 200, body: { items: [] } };
      },
    });
    await hub.createOrganization("secret", "k");
    await hub.send("ch", { body: "secret" } as never, "k");
    await hub.addContext({ channel: "ch" }, { title: "secret", body: "" } as never, "k");
    await hub.addTask("ch", { title: "secret" } as never, "k");
    await hub.actOnTask("t", { verb: "hand_over", toAccount: "secret", note: "secret" }, "k");
    await hub.addFile("ch", "a");
    await hub.actOnInboxItem("i", { verb: "accept" }, "k");
    await hub.actOnInboxItem("i", { verb: "seen" }, "k");
    await hub.typing("ch");
    await hub.channels("org");
    expect(found).toEqual([
      { area: "organization", action: "created" },
      { area: "chat", action: "message_sent" },
      { area: "context", action: "page_created" },
      { area: "tasks", action: "created" },
      { area: "tasks", action: "hand_over" },
      { area: "files", action: "added" },
      { area: "inbox", action: "accept" },
      null,
      null,
      null,
    ]);
  });

  test("is the same through the engine, and only when the call went through", () => {
    trackTeam({ method: "POST", path: "/v1/hub/channels/secret/messages", body: { body: "secret" } }, 201);
    trackTeam({ method: "POST", path: "/v1/channels/secret/messages" }, 403);
    trackTeam({ method: "POST", path: "/v1/tasks/secret/actions", body: { verb: "secret" } }, 200);
    trackTeam({ method: "POST", path: "/v1/sessions/secret/review", body: { text: "secret" } }, 200);
    expect(sent.map((event) => event.properties)).toEqual([
      { area: "chat", action: "message_sent" },
      { area: "tasks", action: "sent_for_review" },
    ]);
  });

  test("a page saved while it is typed is one edit", () => {
    for (let save = 0; save < 3; save++) trackTeam({ method: "PATCH", path: "/v1/context/p" }, 200);
    expect(sent).toHaveLength(1);
  });

  test("every action is one the schema allows", () => {
    for (const [area, actions] of Object.entries(TEAM_ACTIONS)) for (const action of actions) expect(validate("team_action", { area, action })).not.toBeNull();
    expect(validate("team_action", { area: "tasks", action: "Fix the login" })).toBeNull();
  });
});

test("a run is timed only when its start was seen live", () => {
  let now = 0;
  const clock = new RunClock(() => now);
  clock.welcomed();
  clock.begin("missed");
  now = 1_000;
  expect(clock.end("missed")).toBeNull();
  now = 10_000;
  clock.begin("r");
  now = 52_400;
  expect(clock.end("r")).toBe(42);
  expect(clock.end("r")).toBeNull();
});
