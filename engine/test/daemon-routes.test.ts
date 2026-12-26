import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createDaemon, createHub, daemonHubTransport, type DaemonRequest } from "@plural/client";
import { ROUTES, routeOf } from "../src/daemon-routes";

describe("what a page may ask of the daemon", () => {
  test("the routes of the app's own screens are listed", () => {
    for (const [method, path] of [
      ["GET", "/v1/status"],
      ["POST", "/v1/rooms"],
      ["POST", "/v1/hub/channels/ch_01HZX/rooms/r_01HZX/pass"],
      ["DELETE", "/v1/rooms/r_01HZX"],
      ["PUT", "/v1/rooms/r_01HZX/agent"],
      ["POST", "/v1/sessions/r_01HZX/resume"],
      ["DELETE", "/v1/sessions/r_01HZX"],
      ["GET", "/v1/sessions/r_01HZX/worktree"],
      ["POST", "/v1/sessions/r_01HZX/worktree"],
      ["DELETE", "/v1/sessions/r_01HZX/worktree"],
      ["POST", "/v1/sessions/r_01HZX/review"],
      ["POST", "/v1/imports/claude-code%3Aabc/open"],
      ["DELETE", "/v1/agent/key/anthropic"],
      ["POST", "/v1/bridges/telegram/test"],
      ["DELETE", "/v1/bridges/telegram/owners/u%201"],
    ] as const) {
      expect(routeOf(method, path)).not.toBeNull();
    }
  });

  test("a method the route does not have is refused", () => {
    expect(routeOf("GET", "/v1/rooms/r_1")).toBeNull();
    expect(routeOf("PUT", "/v1/rooms")).toBeNull();
    expect(routeOf("DELETE", "/v1/agent")).toBeNull();
    expect(routeOf("PATCH", "/v1/rooms")).toBeNull();
    expect(routeOf("get", "/v1/rooms")).toBeNull();
  });

  test("a page cursor is taken by a hub collection and by nothing else", () => {
    expect(routeOf("GET", "/v1/hub/orgs?cursor=eyJh%3D")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs?limit=1")).toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs?cursor=a&limit=1")).toBeNull();
    expect(routeOf("GET", "/v1/rooms?cursor=a")).toBeNull();
    expect(routeOf("POST", "/v1/hub/orgs?cursor=a")).toBeNull();
  });

  test("the event stream takes where it continues and how long to wait, and chat takes an older page", () => {
    const events = routeOf("GET", "/v1/hub/orgs/org_1/events?after=12&wait=25");
    expect(events?.timeoutMs).toBeGreaterThan(30_000);
    expect(routeOf("GET", "/v1/hub/orgs/org_1/events")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs/org_1/events?after=x")).toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs/org_1/events?wait=25&after=1")).toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/messages?before=50")).not.toBeNull();
    // The hub's place in a chat is text of its own, not a number.
    expect(routeOf("GET", "/v1/hub/channels/ch_1/messages?before=WyIyMDI2LTEyLTIz_-%3D%3D")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/messages?before=a&limit=1")).toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/messages?before=")).toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/messages?cursor=a")).toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/topics?before=1")).toBeNull();
  });

  test("context lists take a status, and search takes its words and a channel", () => {
    expect(routeOf("GET", "/v1/hub/orgs/org_1/context")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/context?status=proposed")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/context?status=deleted")).toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs/org_1/context/search?q=auth%20tokens")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs/org_1/context/search?q=%D1%82%D0%BE%D0%BA%D0%B5%D0%BD&channel=ch_1")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs/org_1/context/search?q=a&limit=5")).toBeNull();
    expect(routeOf("GET", "/v1/hub/orgs/org_1/context/search?q=a&b")).toBeNull();
    // A page is deleted for good only once put away; the hub checks that.
    expect(routeOf("DELETE", "/v1/hub/context/ctx_1")).not.toBeNull();
    expect(routeOf("DELETE", "/v1/hub/context/ctx_1/history")).toBeNull();
  });

  test("a channel's tasks take one list or a search, in the order the client writes them", () => {
    expect(routeOf("GET", "/v1/hub/channels/ch_1/tasks?list=later&mine=1&repo=github.com%2Facme%2Fweb&cursor=41&limit=20")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/tasks?q=refund+%26+mail")).not.toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/tasks?list=all")).toBeNull();
    expect(routeOf("GET", "/v1/hub/channels/ch_1/tasks?q=a&x=1")).toBeNull();
  });

  test("an attachment and a profile with its pictures may be larger than other requests", () => {
    expect(routeOf("POST", "/v1/hub/channels/ch_1/attachments")?.maxBytes).toBeGreaterThan(5 * 1024 * 1024 * 4 / 3);
    expect(routeOf("PATCH", "/v1/hub/me/profile")?.maxBytes).toBeGreaterThan(600_000);
    expect(routeOf("POST", "/v1/hub/channels/ch_1/messages")?.maxBytes).toBeUndefined();
  });

  test("the hub routes here are the ones the daemon forwards", () => {
    const daemon = readFileSync(new URL("../../src/plural/daemon/hub.py", import.meta.url), "utf8");
    const forwarded = [...daemon.matchAll(/^ {4}\("([A-Z]+)", "([^"]+)"\),$/gm)].map(([, method, path]) => `${method} /v1/hub/${path!.replaceAll("{id}", "x_1")}`);
    const listed = ROUTES.filter((route) => route.pattern.source.startsWith(String.raw`^\/v1\/hub\/`));
    expect(forwarded.length).toBe(listed.length);
    for (const asked of forwarded) {
      const [method, path] = asked.split(" ");
      expect(routeOf(method!, path!)).not.toBeNull();
    }
  });

  test("what only the main process may do, and what the app does not offer, is not listed", () => {
    expect(routeOf("POST", "/v1/folders")).toBeNull();
    expect(routeOf("POST", "/v1/folders/pick")).toBeNull();
    expect(routeOf("GET", "/v1/unknown")).toBeNull();
    expect(routeOf("GET", "/")).toBeNull();
  });

  test("a way round the list through the path is refused", () => {
    for (const path of ["/v1/rooms/..", "/v1/rooms/%2e%2e/agent", "/v1/rooms/a%2Fb", "/v1/rooms/a%5Cb", "/v1/rooms/%00", "/v1/rooms/%", "/v1/rooms/.", "/v1/rooms?x=1", "/v1/rooms#x", "/v1/rooms/a\\b", "/v1/rooms/a b", "/v1/rooms//agent", "//v1/rooms", "/v1/rooms/r_1/agent/extra", "/v1/rooms/r_1/"]) {
      expect(routeOf("DELETE", path) ?? routeOf("GET", path) ?? routeOf("PUT", path)).toBeNull();
    }
  });

  test("a long wait is allowed only where a program is waited for", () => {
    const slow = ROUTES.filter((route) => route.timeoutMs > 3 * 60_000).map((route) => `${route.method} ${route.pattern.source}`);
    expect(slow.length).toBe(7);
    expect(routeOf("POST", "/v1/sessions/r_1/task-handover")?.timeoutMs).toBeGreaterThan(5 * 60_000);
    expect(routeOf("POST", "/v1/tasks/tsk_1/change")?.timeoutMs).toBeGreaterThan(5 * 60_000);
    expect(routeOf("POST", "/v1/sessions/r_1/review")?.timeoutMs).toBeGreaterThan(5 * 60_000);
    expect(routeOf("POST", "/v1/tasks/tsk_1/take")?.timeoutMs).toBeGreaterThan(5 * 60_000);
    expect(routeOf("POST", "/v1/rooms/takeover")?.timeoutMs).toBeGreaterThan(15 * 60_000);
    expect(routeOf("POST", "/v1/agent/install")?.timeoutMs).toBe(15 * 60_000);
    expect(routeOf("POST", "/v1/github/clone")?.timeoutMs).toBeGreaterThan(10 * 60_000);
  });
});

// Every call the shared client makes is either listed, or left out on purpose. A new call that is
// neither would fail in the desktop app with "not allowed"; this says so before then.
describe("the shared client and the list agree", () => {
  const sent: DaemonRequest[] = [];
  const transport = {
    async send(request: DaemonRequest) {
      sent.push(request);
      return { status: 200, body: { folder: null, providers: [], rooms: [], sessions: [], teams: [], items: [], identity: "", pairing: "" } };
    },
  };
  const daemon = createDaemon(transport);
  const hub = createHub(daemonHubTransport(transport));
  const agent = { preset: "p", model: "m", baseUrl: "", contextWindow: "", fastModel: "" };
  const calls: (() => Promise<unknown>)[] = [
    () => daemon.status(),
    () => daemon.requireSharing(),
    () => daemon.account(),
    () => daemon.pickFolder(),
    () => daemon.registerFolder("/x"),
    () => daemon.githubRepos(),
    () => daemon.cloneRepo("octo/app"),
    () => daemon.rooms(),
    () => daemon.startRoom("f", ""),
    () => daemon.takeOverRoom("f", "l"),
    () => daemon.takeTask("tsk_1", { folder: "f", textVersion: 1 }),
    () => daemon.taskWork("tsk_1", "f"),
    () => daemon.remarkOnTask("tsk_1", "a", [{ path: "p", line: 1, old: false, text: "x" }]),
    () => daemon.watchEvents("ch_1", { repo: "github.com/acme/shop", checks: true }),
    () => daemon.unwatchEvents("ch_1", "wat_1"),
    () => daemon.stopRoom("r"),
    () => daemon.setRoomAgent("r", agent),
    () => daemon.setRoomRelay("r", true),
    () => daemon.sessions(),
    () => daemon.resumeSession("r"),
    () => daemon.deleteSession("r"),
    () => daemon.sessionFile("r", "src/a b.ts"),
    () => daemon.saveSessionFile("r", { path: "src/a b.ts", text: "x", version: "v" }),
    () => daemon.worktree("r"),
    () => daemon.mergeWorktree("r"),
    () => daemon.discardWorktree("r"),
    () => daemon.outgoingTask("r"),
    () => daemon.pullRequest("r"),
    () => daemon.pullRequestFailures("r"),
    () => daemon.sendTask("r", { title: "T", text: "", files: "f0" }),
    () => daemon.handOverTask("r", { toAccount: null, note: "", files: "f0" }),
    () => daemon.imports("f_abc"),
    () => daemon.importOf("claude-code:0f3c-9a"),
    () => daemon.openImport("codex:1"),
    () => daemon.agentCatalog(),
    () => daemon.saveAgent(agent),
    () => daemon.saveKey("p", "k"),
    () => daemon.forgetKey("p"),
    () => daemon.testAgent(agent),
    () => daemon.installTool("claude"),
    () => daemon.installExtra("e"),
    () => daemon.signIn("claude"),
    () => daemon.bridges(),
    () => daemon.saveBridge("b", {}),
    () => daemon.removeBridge("b"),
    () => daemon.testBridge("b", {}),
    () => daemon.renewPairing("b"),
    () => daemon.removeOwner("b", "o"),
    () => daemon.remoteStatus(),
    () => daemon.setRemote(true),
    () => daemon.shareProject("f"),
    () => daemon.unshareProject("p"),
    () => daemon.openPairing(),
    () => daemon.revokeDevice("k"),
  ];
  const hubCalls: (() => Promise<unknown>)[] = [
    () => hub.organizations(),
    () => hub.createOrganization("Acme", "idempotency-1"),
    () => hub.updateOrganization("org_1", { name: "Acme" }),
    () => hub.deleteOrganization("org_1"),
    () => hub.billing("org_1"),
    () => hub.startCheckout("org_1", "month"),
    () => hub.billingPortal("org_1"),
    () => hub.members("org_1"),
    () => hub.updateMember("org_1", "a_1", { role: "admin" }),
    () => hub.removeMember("org_1", "a_1"),
    () => hub.channels("org_1"),
    () => hub.createChannel("org_1", { name: "api" }, "idempotency-2"),
    () => hub.updateChannel("org_1", "ch_1", { name: "api" }),
    () => hub.archiveChannel("org_1", "ch_1"),
    () => hub.invites("org_1"),
    () => hub.createInvite("org_1", {}, "idempotency-3"),
    () => hub.revokeInvite("org_1", "inv_1"),
    () => hub.previewInvite("invite-code_1234567"),
    () => hub.acceptInvite("invite-code_1234567", "Me"),
    () => hub.rooms("ch_1"),
    () => hub.updateRoom("ch_1", "r_1", { title: "t" }),
    () => hub.roomPass("ch_1", "r_1", "k"),
    () => hub.removeRoom("ch_1", "r_1"),
    () => hub.askToEnter("ch_1", "r_1", "please"),
    () => hub.conversations("org_1"),
    () => hub.startConversation("org_1", ["a_2"]),
    () => hub.connectors("org_1"),
    () => hub.addConnector("org_1", { name: "github", title: "GitHub", url: "https://x.example/mcp" }),
    () => hub.removeConnector("conn_1"),
    () => hub.setConnectorSearch("conn_1", { tool: "search", argument: "query" }),
    () => hub.channelConnectors("ch_1"),
    () => hub.turnOnConnector("ch_1", "conn_1"),
    () => hub.turnOffConnector("ch_1", "conn_1"),
    () => hub.connectorCalls("org_1", "100"),
    () => hub.connectorConsents("org_1"),
    () => hub.allowConnector("ccon_1"),
    () => hub.declineConnector("ccon_1"),
    () => hub.orgSkills("org_1"),
    () => hub.orgAssistant("org_1"),
    () => hub.updateOrgAssistant("org_1", { enabled: false }),
    () => hub.addOrgSkill("org_1", { name: "deploy", description: "d", body: "b" }),
    () => hub.channelSkills("ch_1"),
    () => hub.addChannelSkill("ch_1", { name: "deploy", description: "d", body: "b" }),
    () => hub.roomSkills("ch_1", "r_1"),
    () => hub.addRoomSkill("ch_1", "r_1", { name: "deploy", description: "d", body: "b" }),
    () => hub.turnOffSkill("ch_1", "r_1", "skill_1"),
    () => hub.turnOnSkill("ch_1", "r_1", "skill_1"),
    () => hub.updateSkill("skill_1", { body: "b" }),
    () => hub.removeSkill("skill_1"),
    () => hub.roomRequests("ch_1", "r_1"),
    () => hub.roomRequestsIn("org_1"),
    () => hub.letIn("ch_1", "r_1", "a_1"),
    () => hub.keepOut("ch_1", "r_1", "a_1"),
    () => hub.profile(),
    () => hub.updateProfile({ about: "hi" }),
    () => hub.setPresence("dnd"),
    () => hub.profiles("org_1"),
    () => hub.updateOrgProfile("org_1", { name: "Bek" }),
    () => hub.upload("ch_1", { kind: "image", name: "a.png", mime: "image/png", data: "AAAA" }),
    () => hub.attachment("att_1"),
    () => hub.events("org_1", "12", 25),
    () => hub.messages("ch_1", "50"),
    () => hub.send("ch_1", { body: "hi" }, "idempotency-4"),
    () => hub.typing("ch_1"),
    () => hub.topics("ch_1"),
    () => hub.createTopic("ch_1", { title: "t" }, "idempotency-5"),
    () => hub.updateTopic("tp_1", { title: "t" }),
    () => hub.deleteTopic("tp_1"),
    () => hub.topicMessages("tp_1"),
    () => hub.sendInTopic("tp_1", { body: "hi" }, "idempotency-6"),
    () => hub.editMessage("msg_1", "hi"),
    () => hub.deleteMessage("msg_1"),
    () => hub.react("msg_1", "👀", true),
    () => hub.context({ organization: "org_1" }),
    () => hub.addContext({ organization: "org_1" }, { title: "Company", body: "Plural" }, "idempotency-8"),
    () => hub.changeContext("ctx_1", { pinned: true }),
    () => hub.deleteContext("ctx_1"),
    () => hub.contextHistory("ctx_1"),
    () => hub.searchContext("org_1", "auth tokens", "ch_1"),
    () => hub.taskInbox(),
    () => hub.tasks("ch_1", { list: "later", mine: true, repo: "github.com/acme/web", cursor: "41", limit: 20 }),
    () => hub.task("tsk_1"),
    () => hub.taskWatches("ch_1"),
    () => hub.watchEvents("ch_1", { repo: "github.com/acme/shop", checks: true }),
    () => hub.unwatchEvents("wat_1"),
    () => hub.addTask("ch_1", { title: "Refunds" }, "idempotency-12"),
    () => hub.changeTask("tsk_1", { textVersion: 1, text: "More" }),
    () => hub.linkTask("tsk_1", { branch: "plural/t1" }),
    () => hub.addTaskFile("tsk_1", { id: "att_1" }),
    () => hub.removeTaskFile("tsk_1", "att_1"),
    () => hub.actOnTask("tsk_1", { verb: "take", textVersion: 1 }, "idempotency-13"),
    () => hub.taskStory("tsk_1"),
    () => hub.tellTask("tsk_1", { title: "T", chapters: [{ title: "C", pieces: ["p"] }] }),
    () => hub.files("ch_1", { query: "план 1", madeBy: "agent", cursor: "50", limit: 20 }),
    () => hub.file("att_1"),
    () => hub.addFile("ch_1", "att_1"),
    () => hub.addFileVersion("att_1", { attachment: "att_2", baseVersion: 1, resolves: ["fnt_1"] }),
    () => hub.deleteFile("att_1"),
    () => hub.addFileNote("att_1", { version: 1, body: "Why?", quote: "one" }, "idempotency-14"),
    () => hub.resolveFileNote("att_1", "fnt_1", true),
    () => hub.deleteFileNote("att_1", "fnt_1"),
    () => hub.inbox(),
    () => hub.sentInbox(),
    () => hub.sendToInbox({ organization: "org_1", toAccount: "a_2", kind: "ask", text: "hi" }, "idempotency-10"),
    () => hub.actOnInboxItem("itm_1", { verb: "accept" }, "idempotency-11"),
  ];
  // The same operations again, on the other route they reach: closing a room besides opening it, a channel's context besides the organization's.
  const otherRoutes: (() => Promise<unknown>)[] = [
    () => daemon.setRoomRelay("r", false),
    () => hub.context({ channel: "ch_1" }, "proposed"),
    () => hub.attachment("att_1", true),
    () => hub.addContext({ channel: "ch_1" }, { title: "Rule", body: "Review" }, "idempotency-9"),
  ];
  const left_out = (request: DaemonRequest): boolean => request.path.startsWith("/v1/folders");

  test("each call is listed or left out on purpose", async () => {
    for (const call of [...calls, ...hubCalls, ...otherRoutes]) await call();
    expect(sent.length).toBe(calls.length + hubCalls.length + otherRoutes.length);
    const unlisted = sent.filter((request) => routeOf(request.method, request.path) === null && !left_out(request));
    expect(unlisted).toEqual([]);
  });

  test("every operation of the shared client is in the list above", () => {
    expect(Object.keys(daemon).length).toBe(calls.length);
    // The host shares a room itself, so the app has no way to publish one.
    expect(Object.keys(hub).filter((name) => name !== "publishRoom").length).toBe(hubCalls.length);
  });

  test("every listed route is used by the shared client", () => {
    const used = new Set(sent.map((request) => routeOf(request.method, request.path)));
    for (const route of ROUTES) expect(used.has(route)).toBe(true);
  });
});
