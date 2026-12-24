import { describe, expect, it, vi } from "vitest";
import { hostAtLeast } from "../src/daemon/operations";
import { createDaemon, DaemonError, daemonMessage, fetchTransport, forwardTransport, type DaemonReply, type DaemonRequest, type DaemonTransport } from "../src/daemon";

const agent = { preset: "ollama", model: "qwen3:4b", baseUrl: "", contextWindow: "", fastModel: "" };

// A transport that answers with what it is given and remembers what it was asked.
function recording(answer: (request: DaemonRequest) => DaemonReply = () => ({ status: 200, body: {} })) {
  const sent: DaemonRequest[] = [];
  const transport: DaemonTransport = {
    async send(request) {
      sent.push(request);
      return answer(request);
    },
  };
  return { sent, daemon: createDaemon(transport) };
}

describe("what each call sends", () => {
  const calls: [string, (d: ReturnType<typeof createDaemon>) => Promise<unknown>, DaemonRequest][] = [
    ["pick a folder", (d) => d.pickFolder(), { method: "POST", path: "/v1/folders/pick" }],
    ["list GitHub repositories", (d) => d.githubRepos(), { method: "GET", path: "/v1/github/repos" }],
    ["clone a repository", (d) => d.cloneRepo("octo/app"), { method: "POST", path: "/v1/github/clone", body: { repo: "octo/app" } }],
    ["register a folder", (d) => d.registerFolder("/Users/a/app"), { method: "POST", path: "/v1/folders", body: { path: "/Users/a/app" } }],
    ["start a room", (d) => d.startRoom("f_1", "  Spike  "), { method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: "Spike" } }],
    ["start with an agent", (d) => d.startRoom("f_1", "", { agent }), { method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: null, agent } }],
    ["start a room that stays on this computer", (d) => d.startRoom("f_1", "", { local: true }), { method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: null, local: true } }],
    ["take a room over", (d) => d.takeOverRoom("f_1", "wss://r/x?token=t"), { method: "POST", path: "/v1/rooms/takeover", body: { folder: "f_1", link: "wss://r/x?token=t" } }],
    ["stop a room", (d) => d.stopRoom("r_1"), { method: "DELETE", path: "/v1/rooms/r_1" }],
    ["switch a room's agent", (d) => d.setRoomAgent("r_1", agent), { method: "PUT", path: "/v1/rooms/r_1/agent", body: { agent } }],
    ["continue a session", (d) => d.resumeSession("r_a b"), { method: "POST", path: "/v1/sessions/r_a%20b/resume" }],
    ["continue a session off the relay", (d) => d.resumeSession("r_1", { relayOnRequest: true }), { method: "POST", path: "/v1/sessions/r_1/resume", body: { relay_on_request: true } }],
    ["send a task for review", (d) => d.sendTask("r_a", { title: "T", text: "", files: "f0" }), { method: "POST", path: "/v1/sessions/r_a/review", body: { title: "T", text: "", files: "f0" } }],
    ["watch a repository's events", (d) => d.watchEvents("ch_1", { repo: "github.com/acme/shop", checks: true }), { method: "PUT", path: "/v1/channels/ch_1/watches", body: { repo: "github.com/acme/shop", checks: true } }],
    ["watch them no more", (d) => d.unwatchEvents("ch_1", "wat_1"), { method: "DELETE", path: "/v1/channels/ch_1/watches/wat_1" }],
    ["take a team's task", (d) => d.takeTask("tsk_1", { folder: "f_1", textVersion: 3, agent, relayOnRequest: true }), { method: "POST", path: "/v1/tasks/tsk_1/take", body: { folder: "f_1", text_version: 3, agent, relay_on_request: true } }],
    ["start a room off the relay", (d) => d.startRoom("f_1", "", { relayOnRequest: true }), { method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: null, relay_on_request: true } }],
    ["open a room to others", (d) => d.setRoomRelay("r_1", true), { method: "PUT", path: "/v1/rooms/r_1/relay" }],
    ["close a room to others", (d) => d.setRoomRelay("r_1", false), { method: "DELETE", path: "/v1/rooms/r_1/relay" }],
    ["delete a session", (d) => d.deleteSession("r_1"), { method: "DELETE", path: "/v1/sessions/r_1" }],
    ["save the agent", (d) => d.saveAgent(agent), { method: "PUT", path: "/v1/agent", body: { agent } }],
    ["save a key", (d) => d.saveKey("anthropic", "sk-1"), { method: "PUT", path: "/v1/agent/key", body: { preset: "anthropic", key: "sk-1" } }],
    ["forget a key", (d) => d.forgetKey("a/b"), { method: "DELETE", path: "/v1/agent/key/a%2Fb" }],
    ["test the agent without a key", (d) => d.testAgent(agent, ""), { method: "POST", path: "/v1/agent/test", body: { choice: agent } }],
    ["test the agent with a typed key", (d) => d.testAgent(agent, "k"), { method: "POST", path: "/v1/agent/test", body: { choice: agent, key: "k" } }],
    ["install a tool", (d) => d.installTool("claude"), { method: "POST", path: "/v1/agent/install", body: { tool: "claude" } }],
    ["install an extra", (d) => d.installExtra("openai"), { method: "POST", path: "/v1/agent/install", body: { extra: "openai" } }],
    ["sign in a tool", (d) => d.signIn("codex"), { method: "POST", path: "/v1/agent/sign-in", body: { tool: "codex" } }],
    ["save a chat app", (d) => d.saveBridge("telegram", { token: "t" }, true), { method: "PUT", path: "/v1/bridges/telegram", body: { values: { token: "t" }, enabled: true } }],
    ["save a chat app without a switch", (d) => d.saveBridge("telegram", {}), { method: "PUT", path: "/v1/bridges/telegram", body: { values: {} } }],
    ["remove a chat app", (d) => d.removeBridge("telegram"), { method: "DELETE", path: "/v1/bridges/telegram" }],
    ["test a chat app", (d) => d.testBridge("telegram", { token: "t" }), { method: "POST", path: "/v1/bridges/telegram/test", body: { values: { token: "t" } } }],
    ["renew a pairing", (d) => d.renewPairing("telegram"), { method: "POST", path: "/v1/bridges/telegram/pairing" }],
    ["remove an owner", (d) => d.removeOwner("telegram", "u 1"), { method: "DELETE", path: "/v1/bridges/telegram/owners/u%201" }],
    ["turn remote access on", (d) => d.setRemote(true), { method: "PUT", path: "/v1/remote", body: { enabled: true } }],
    ["share a project", (d) => d.shareProject("f_1"), { method: "POST", path: "/v1/remote/projects", body: { folder: "f_1" } }],
    ["unshare a project", (d) => d.unshareProject("p_1"), { method: "DELETE", path: "/v1/remote/projects/p_1" }],
    ["open a pairing", (d) => d.openPairing(), { method: "POST", path: "/v1/remote/pair" }],
    ["revoke a device", (d) => d.revokeDevice("k/1"), { method: "DELETE", path: "/v1/remote/devices/k%2F1" }],
  ];
  it.each(calls)("%s", async (_name, call, expected) => {
    const { sent, daemon } = recording((request) => (request.path === "/v1/folders/pick" ? { status: 200, body: { folder: null } } : { status: 200, body: { identity: "x", pairing: "p" } }));
    await call(daemon);
    expect(sent).toEqual([expected]);
  });
});

describe("what comes back", () => {
  it("reads lists out of their envelopes", async () => {
    const answers: Record<string, unknown> = {
      "/v1/rooms": { rooms: [{ room: "r_1" }] },
      "/v1/sessions": { sessions: [{ room: "r_2" }] },
      "/v1/bridges": { providers: [{ id: "telegram" }] },
    };
    const { daemon } = recording((request) => ({ status: 200, body: answers[request.path] }));
    expect(await daemon.rooms()).toEqual([{ room: "r_1" }]);
    expect(await daemon.sessions()).toEqual([{ room: "r_2" }]);
    expect(await daemon.bridges()).toEqual([{ id: "telegram" }]);
  });

  it("says the folder is none when the dialog was closed", async () => {
    const { daemon } = recording(() => ({ status: 200, body: { folder: null } }));
    expect(await daemon.pickFolder()).toBeNull();
    const chosen = recording(() => ({ status: 200, body: { folder: "f_1", name: "app" } }));
    expect(await chosen.daemon.pickFolder()).toEqual({ folder: "f_1", name: "app" });
  });

  it("has nothing to offer from an older daemon that answers 404", async () => {
    const { daemon } = recording(() => ({ status: 404, body: { error: { code: "not_found", message: "Not Found" } } }));
    expect(await daemon.rooms()).toBeNull();
    expect(await daemon.sessions()).toBeNull();
    expect(await daemon.remoteStatus()).toBeNull();
    // Only the lists have an older answer; a call that changes something fails.
    await expect(daemon.stopRoom("r_1")).rejects.toBeInstanceOf(DaemonError);
  });

  it("keeps the code and the extras of the daemon's refusal", async () => {
    const { daemon } = recording(() => ({ status: 403, body: { error: { code: "wrong_account", message: "x", linked_email: "alia@example.com" } } }));
    const error = (await daemon.startRoom("f_1", "").catch((caught: unknown) => caught)) as DaemonError;
    expect(error).toBeInstanceOf(DaemonError);
    expect([error.status, error.code, error.linkedEmail]).toEqual([403, "wrong_account", "alia@example.com"]);
    const several = recording(() => ({ status: 409, body: { error: { code: "several_files", message: "x", matches: ["a/go.mod", "b/go.mod"] } } }));
    expect(((await several.daemon.sessionFile("r", "go.mod").catch((caught: unknown) => caught)) as DaemonError).matches).toEqual(["a/go.mod", "b/go.mod"]);
    const odd = recording(() => ({ status: 500, body: undefined }));
    expect(((await odd.daemon.stopRoom("r").catch((caught: unknown) => caught)) as DaemonError).code).toBe("failed");
  });

  it("an answer with no body is nothing", async () => {
    const { daemon } = recording(() => ({ status: 204, body: undefined }));
    expect(await daemon.deleteSession("r_1")).toBeUndefined();
  });
});

describe("status", () => {
  it("says what a daemon reports", async () => {
    const { daemon } = recording(() => ({ status: 200, body: { daemon: true, version: "0.3.2", linked: true } }));
    expect(await daemon.status()).toEqual({ version: "0.3.2", linked: true });
  });
  it("is null when nothing answers, something else does or it fails", async () => {
    expect(await recording(() => ({ status: 200, body: { hello: "world" } })).daemon.status()).toBeNull();
    expect(await recording(() => ({ status: 500, body: {} })).daemon.status()).toBeNull();
    const broken = createDaemon({ send: () => Promise.reject(new DaemonError(0, "unreachable", "x")) });
    expect(await broken.status()).toBeNull();
  });
});

describe("the fetch transport", () => {
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("asks for headers once per request and sends a body as JSON", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    let tickets = 0;
    const transport = fetchTransport({
      base: "http://127.0.0.1:47831",
      headers: async () => ({ authorization: `Bearer t${++tickets}` }),
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return json({ ok: true });
      }) as typeof fetch,
    });
    await transport.send({ method: "POST", path: "/v1/rooms", body: { folder: "f" } });
    await transport.send({ method: "GET", path: "/v1/rooms" });
    expect(seen.map((call) => call.url)).toEqual(["http://127.0.0.1:47831/v1/rooms", "http://127.0.0.1:47831/v1/rooms"]);
    expect(seen.map((call) => (call.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer t1", "Bearer t2"]);
    expect(seen[0]!.init.body).toBe('{"folder":"f"}');
    expect((seen[0]!.init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(seen[1]!.init.body).toBeUndefined();
    expect((seen[1]!.init.headers as Record<string, string>)["content-type"]).toBeUndefined();
  });

  it("an answer with no content, a body that is not JSON and an unreachable daemon", async () => {
    const answer = (response: Response | Error) => fetchTransport({ base: "http://x", fetch: (() => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response))) as unknown as typeof fetch });
    expect(await answer(new Response(null, { status: 204 })).send({ method: "DELETE", path: "/v1/rooms/r" })).toEqual({ status: 204, body: undefined });
    expect(await answer(new Response("<html>", { status: 502 })).send({ method: "GET", path: "/v1/rooms" })).toEqual({ status: 502, body: undefined });
    const error = (await answer(new TypeError("blocked")).send({ method: "GET", path: "/v1/rooms" }).catch((caught: unknown) => caught)) as DaemonError;
    expect([error.status, error.code]).toEqual([0, "unreachable"]);
  });
});

describe("the forwarding transport", () => {
  it("hands the call to the main process and returns its answer", async () => {
    const invoke = vi.fn(async (request: DaemonRequest) => ({ status: 200, body: { echoed: request.path } }));
    const transport = forwardTransport(invoke);
    expect(await transport.send({ method: "GET", path: "/v1/rooms" })).toEqual({ status: 200, body: { echoed: "/v1/rooms" } });
    expect(invoke).toHaveBeenCalledWith({ method: "GET", path: "/v1/rooms" });
  });

  it("a call the main process did not make is an error that says why", async () => {
    const refused = forwardTransport(async () => ({ status: 0, body: { error: { code: "not_allowed", message: "The app may not ask the engine for that." } } }));
    const error = (await refused.send({ method: "GET", path: "/v1/x" }).catch((caught: unknown) => caught)) as DaemonError;
    expect([error.status, error.code]).toEqual([0, "not_allowed"]);
    const silent = forwardTransport(async () => ({ status: 0, body: undefined }));
    expect(((await silent.send({ method: "GET", path: "/v1/x" }).catch((caught: unknown) => caught)) as DaemonError).code).toBe("unreachable");
    const broken = forwardTransport(() => Promise.reject(new Error("ipc closed")));
    expect(((await broken.send({ method: "GET", path: "/v1/x" }).catch((caught: unknown) => caught)) as DaemonError).code).toBe("unreachable");
  });

  it("an error status of the daemon passes through for the caller to read", async () => {
    const { daemon } = { daemon: createDaemon(forwardTransport(async () => ({ status: 409, body: { error: { code: "session_busy", message: "m" } } }))) };
    expect(((await daemon.deleteSession("r_1").catch((caught: unknown) => caught)) as DaemonError).code).toBe("session_busy");
  });
});

describe("daemonMessage", () => {
  it("names both accounts when they differ", () => {
    const error = new DaemonError(403, "wrong_account", "x", "alia@example.com");
    expect(daemonMessage(error, "bob@example.com")).toBe("Plural on this computer belongs to alia@example.com, and you are signed in as bob@example.com.");
  });
  it("says what to do for the common refusals and passes the rest through", () => {
    expect(daemonMessage(new DaemonError(409, "not_linked", "x"))).toContain("plural login");
    expect(daemonMessage(new DaemonError(403, "local_only", "x"))).toContain("this computer");
    expect(daemonMessage(new DaemonError(409, "host_failed", "no provider configured"))).toBe("no provider configured");
  });
});

describe("a session in a worktree of its own", () => {
  const answering = (worktrees: boolean) => (request: DaemonRequest): DaemonReply =>
    request.path === "/v1/status" ? { status: 200, body: { daemon: true, version: "0.5.0", linked: true, ...(worktrees ? { worktrees: true } : {}) } } : { status: 201, body: { room: "r_1" } };

  it("is asked of a host that makes one", async () => {
    const started = recording(answering(true));
    await started.daemon.startRoom("f_1", "", { worktree: true });
    expect(started.sent.at(-1)).toEqual({ method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: null, worktree: true } });
  });

  it("is refused before an older host starts the agent in the folder itself", async () => {
    const started = recording(answering(false));
    await expect(started.daemon.startRoom("f_1", "", { worktree: true })).rejects.toMatchObject({ code: "no_worktrees" });
    expect(started.sent.every((request) => request.path === "/v1/status")).toBe(true);
  });

  it("is read, merged and discarded by the session's id", async () => {
    const started = recording(answering(true));
    await started.daemon.worktree("r_a");
    await started.daemon.mergeWorktree("r_a");
    await started.daemon.discardWorktree("r_a");
    expect(started.sent.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /v1/sessions/r_a/worktree", "POST /v1/sessions/r_a/worktree", "DELETE /v1/sessions/r_a/worktree"]);
  });
});

describe("sharing a room in a channel", () => {
  const answering = (version: string) => (request: DaemonRequest): DaemonReply => (request.path === "/v1/status" ? { status: 200, body: { daemon: true, version, linked: true } } : { status: 201, body: { room: "r_1" } });
  const shared = { method: "POST", path: "/v1/rooms", body: { folder: "f_1", title: null, visibility: "shared", channel: "ch_1" } };
  const resumed = { method: "POST", path: "/v1/sessions/r_a/resume", body: { visibility: "shared", channel: "ch_1" } };

  it("sends the channel to a host that takes it", async () => {
    const started = recording(answering("0.4.0"));
    await started.daemon.startRoom("f_1", "", { channel: "ch_1" });
    expect(started.sent.at(-1)).toEqual(shared);
    const continued = recording(answering("0.10.2"));
    await continued.daemon.resumeSession("r_a", { channel: "ch_1" });
    expect(continued.sent.at(-1)).toEqual(resumed);
  });

  it("refuses before a host that would drop the channel starts a private room", async () => {
    for (const version of ["0.3.1", "0.3.99", ""]) {
      const started = recording(answering(version));
      await expect(started.daemon.startRoom("f_1", "", { channel: "ch_1" })).rejects.toMatchObject({ code: "host_too_old" });
      await expect(started.daemon.resumeSession("r_a", { channel: "ch_1" })).rejects.toMatchObject({ code: "host_too_old" });
      await expect(started.daemon.requireSharing()).rejects.toBeInstanceOf(DaemonError);
      expect(started.sent.every((request) => request.path === "/v1/status")).toBe(true);
    }
  });

  it("continues a session where the person chose only on a host that takes it", async () => {
    const answer = (continues: boolean) => (request: DaemonRequest): DaemonReply => (request.path === "/v1/status" ? { status: 200, body: { daemon: true, version: "0.4.12", linked: true, continues } } : { status: 201, body: { room: "r_1" } });
    const fresh = recording(answer(true));
    await fresh.daemon.openImport("codex:c1", { channel: "ch_1", audience: "hidden" });
    expect(fresh.sent.at(-1)).toEqual({ method: "POST", path: "/v1/imports/codex%3Ac1/open", body: { visibility: "shared", channel: "ch_1", audience: "hidden" } });
    await fresh.daemon.resumeSession("r_a", { organization: "org_1" });
    expect(fresh.sent.at(-1)).toEqual({ method: "POST", path: "/v1/sessions/r_a/resume", body: { organization: "org_1" } });
    const old = recording(answer(false));
    await expect(old.daemon.openImport("codex:c1", { channel: "ch_1" })).rejects.toMatchObject({ code: "host_too_old" });
    await expect(old.daemon.resumeSession("r_a", { channel: "ch_1", audience: "private" })).rejects.toMatchObject({ code: "host_too_old" });
    expect(old.sent.every((request) => request.path === "/v1/status")).toBe(true);
  });

  it("asks nothing extra for a room that is not shared", async () => {
    const started = recording(answering("0.3.1"));
    await started.daemon.startRoom("f_1", "");
    await started.daemon.resumeSession("r_a");
    expect(started.sent.map((request) => request.path)).toEqual(["/v1/rooms", "/v1/sessions/r_a/resume"]);
  });

  it("lets the call say so when nobody answers", async () => {
    const started = recording((request) => (request.path === "/v1/status" ? { status: 0, body: undefined } : { status: 201, body: { room: "r_1" } }));
    await started.daemon.startRoom("f_1", "", { channel: "ch_1" });
    expect(started.sent.at(-1)).toEqual(shared);
  });

  it("compares versions by their first three numbers", () => {
    expect([hostAtLeast("0.4.0", "0.4.0"), hostAtLeast("0.4.1.dev2", "0.4.0"), hostAtLeast("1.0.0", "0.4.0"), hostAtLeast("0.10.0", "0.4.0")]).toEqual([true, true, true, true]);
    expect([hostAtLeast("0.3.9", "0.4.0"), hostAtLeast("0.4", "0.4.0"), hostAtLeast("", "0.4.0"), hostAtLeast("dev", "0.4.0")]).toEqual([false, false, false, false]);
  });

  it("tells the person what to do", () => {
    expect(daemonMessage(new DaemonError(426, "host_too_old", "x"))).toContain("plural stop");
  });
});
