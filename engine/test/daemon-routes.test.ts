import { describe, expect, test } from "bun:test";
import { createDaemon, type DaemonRequest } from "@plural/client";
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

  test("what only the main process may do, and what the app does not offer, is not listed", () => {
    expect(routeOf("POST", "/v1/folders")).toBeNull();
    expect(routeOf("POST", "/v1/folders/pick")).toBeNull();
    expect(routeOf("GET", "/v1/remote")).toBeNull();
    expect(routeOf("POST", "/v1/remote/pair")).toBeNull();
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
    expect(slow.length).toBe(2);
    expect(routeOf("POST", "/v1/rooms/takeover")?.timeoutMs).toBeGreaterThan(15 * 60_000);
    expect(routeOf("POST", "/v1/agent/install")?.timeoutMs).toBe(15 * 60_000);
  });
});

// Every call the shared client makes is either listed, or left out on purpose. A new call that is
// neither would fail in the desktop app with "not allowed"; this says so before then.
describe("the shared client and the list agree", () => {
  const sent: DaemonRequest[] = [];
  const daemon = createDaemon({
    async send(request) {
      sent.push(request);
      return { status: 200, body: { folder: null, providers: [], rooms: [], sessions: [], teams: [], identity: "", pairing: "" } };
    },
  });
  const agent = { preset: "p", model: "m", baseUrl: "", contextWindow: "", fastModel: "" };
  const calls: (() => Promise<unknown>)[] = [
    () => daemon.status(),
    () => daemon.account(),
    () => daemon.pickFolder(),
    () => daemon.registerFolder("/x"),
    () => daemon.rooms(),
    () => daemon.startRoom("f", ""),
    () => daemon.takeOverRoom("f", "l"),
    () => daemon.stopRoom("r"),
    () => daemon.setRoomAgent("r", agent),
    () => daemon.sessions(),
    () => daemon.resumeSession("r"),
    () => daemon.deleteSession("r"),
    () => daemon.settings(),
    () => daemon.teams(),
    () => daemon.roomPass("ch_1", "r_1", "k"),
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
  const left_out = (request: DaemonRequest): boolean => request.path.startsWith("/v1/folders") || request.path.startsWith("/v1/remote");

  test("each call is listed or left out on purpose", async () => {
    for (const call of calls) await call();
    expect(sent.length).toBe(calls.length);
    const unlisted = sent.filter((request) => routeOf(request.method, request.path) === null && !left_out(request));
    expect(unlisted).toEqual([]);
  });

  test("every operation of the shared client is in the list above", () => {
    expect(Object.keys(daemon).length).toBe(calls.length);
  });

  test("every listed route is used by the shared client", () => {
    const used = new Set(sent.map((request) => routeOf(request.method, request.path)));
    for (const route of ROUTES) expect(used.has(route)).toBe(true);
  });
});
