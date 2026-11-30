import { afterEach, describe, expect, test, vi } from "vitest";
import { computerSessions, computerTeams, DaemonError, daemonMessage, daemonStatus, pickFolder, relayProblem, resumeSession, startRoom, takeOverRoom } from "./daemon";

// The build under test has no accounts address, so the accounts service is reached at a bare path.
const TICKETS = "/tickets";
const DAEMON = "http://127.0.0.1:47831";

afterEach(() => vi.unstubAllGlobals());

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// Routes the accounts service and the daemon to canned answers and records what the daemon was sent.
function wire(daemon: (path: string, init: RequestInit) => Response) {
  const sent: { path: string; auth: string | null; body: string | null }[] = [];
  let tickets = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url === TICKETS) {
      tickets += 1;
      return json({ ticket: `ticket-${tickets}`, expires_at: "2026-11-10T00:01:00Z" });
    }
    const headers = new Headers(init.headers);
    sent.push({ path: url.slice(DAEMON.length), auth: headers.get("authorization"), body: typeof init.body === "string" ? init.body : null });
    return daemon(url.slice(DAEMON.length), init);
  });
  return sent;
}

describe("daemonStatus", () => {
  test("says what a daemon reports", async () => {
    wire(() => json({ daemon: true, version: "0.2.22", linked: true }));
    expect(await daemonStatus(DAEMON)).toEqual({ version: "0.2.22", linked: true });
  });
  test("is null when nothing answers or something else does", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("blocked")));
    expect(await daemonStatus(DAEMON)).toBeNull();
    vi.stubGlobal("fetch", async () => json({ hello: "world" }));
    expect(await daemonStatus(DAEMON)).toBeNull();
    vi.stubGlobal("fetch", async () => json({}, 500));
    expect(await daemonStatus(DAEMON)).toBeNull();
  });
});

describe("asking the daemon", () => {
  test("every call carries a ticket of its own", async () => {
    const sent = wire((path) => (path === "/v1/folders/pick" ? json({ folder: "f_1", name: "app" }) : json({ room: "r_1", guest_link: "g", host_link: "h", folder: "app", title: null }, 201)));
    expect(await pickFolder(DAEMON)).toEqual({ folder: "f_1", name: "app" });
    await startRoom("f_1", "  Spike  ", {}, DAEMON);
    expect(sent.map((call) => call.auth)).toEqual(["Bearer ticket-1", "Bearer ticket-2"]);
    expect(JSON.parse(sent[1]!.body ?? "{}")).toEqual({ folder: "f_1", title: "Spike" });
  });
  test("the agent the person chose goes with the room, and no key with it", async () => {
    const sent = wire(() => json({ room: "r", guest_link: "g", host_link: "h", folder: "x", title: null, agent: "Ollama (local) · qwen3:4b" }, 201));
    const agent = { preset: "ollama", model: "qwen3:4b", baseUrl: "", contextWindow: "", fastModel: "" };
    expect((await startRoom("f_1", "", { agent }, DAEMON)).agent).toBe("Ollama (local) · qwen3:4b");
    expect(JSON.parse(sent[0]!.body ?? "{}")).toEqual({ folder: "f_1", title: null, agent });
  });
  test("a relay goes with the room when the page names one", async () => {
    const sent = wire(() => json({ room: "r", guest_link: "g", host_link: "h", folder: "x", title: null, agent: "" }, 201));
    await startRoom("f_1", "", { relay: "  wss://relay.example.org " }, DAEMON);
    await startRoom("f_1", "", { relay: "" }, DAEMON);
    expect(sent.map((call) => JSON.parse(call.body ?? "{}").relay)).toEqual(["wss://relay.example.org", ""]);
  });
  test("a room goes to a team when the page names one", async () => {
    const sent = wire(() => json({ room: "r", guest_link: "g", host_link: "h", folder: "x", title: null, agent: "" }, 201));
    await startRoom("f_1", "", { team: "t_1" }, DAEMON);
    expect(JSON.parse(sent[0]!.body ?? "{}").team).toBe("t_1");
  });
  test("the computer's teams are listed, and an older daemon has none to offer", async () => {
    wire(() => json({ teams: [{ id: "t_1", name: "Backend", role: "owner", relay: "wss://r" }], errors: [] }));
    expect((await computerTeams(DAEMON))?.map((item) => item.name)).toEqual(["Backend"]);
    wire(() => json({ error: { code: "not_found", message: "Not Found" } }, 404));
    expect(await computerTeams(DAEMON)).toBeNull();
  });
  test("a closed dialog is no folder", async () => {
    wire(() => json({ folder: null }));
    expect(await pickFolder(DAEMON)).toBeNull();
  });
  test("an empty title is sent as none", async () => {
    const sent = wire(() => json({ room: "r", guest_link: "g", host_link: "h", folder: "x", title: null }, 201));
    await startRoom("f_1", "   ", {}, DAEMON);
    expect(JSON.parse(sent[0]!.body ?? "{}")).toEqual({ folder: "f_1", title: null });
  });
  test("the daemon's refusal becomes an error that keeps its code", async () => {
    wire(() => json({ error: { code: "wrong_account", message: "x", linked_email: "alia@example.com" } }, 403));
    const error = await startRoom("f_1", "", {}, DAEMON).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DaemonError);
    expect((error as DaemonError).linkedEmail).toBe("alia@example.com");
  });
  test("a ticket the computer cannot verify is not called an expired sign-in", async () => {
    wire(() => json({ error: { code: "bad_ticket", message: "the ticket is forged", reason: "forged" } }, 401));
    const forged = (await startRoom("f_1", "", {}, DAEMON).catch((caught: unknown) => caught)) as DaemonError;
    expect(daemonMessage(forged)).toContain("different Plural accounts service");
    expect(daemonMessage(new DaemonError(401, "bad_ticket", "x", null, "expired"))).toBe("Your sign-in expired. Try again.");
  });
  test("an unreachable daemon is an error, not a crash", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === TICKETS) {
        return json({ ticket: "t", expires_at: "2026-11-10T00:01:00Z" });
      }
      throw new TypeError("blocked");
    });
    const error = await pickFolder(DAEMON).catch((caught: unknown) => caught);
    expect((error as DaemonError).code).toBe("unreachable");
  });
});

describe("daemonMessage", () => {
  test("names both accounts when they differ", () => {
    const error = new DaemonError(403, "wrong_account", "x", "alia@example.com");
    expect(daemonMessage(error, "bob@example.com")).toBe("Plural on this computer belongs to alia@example.com, and you are signed in as bob@example.com.");
  });
  test("says what to do for the common refusals and passes the rest through", () => {
    expect(daemonMessage(new DaemonError(409, "not_linked", "x"))).toContain("plural login");
    expect(daemonMessage(new DaemonError(409, "host_failed", "no provider configured"))).toBe("no provider configured");
  });
});

test("a relay address is checked the way the computer checks it", () => {
  expect(relayProblem("")).toBeNull();
  expect(relayProblem("wss://relay.example.org")).toBeNull();
  expect(relayProblem("ws://192.168.1.4:8787")).toBeNull();
  expect(relayProblem("https://relay.example.org")).toContain("wss://");
  expect(relayProblem("relay.example.org")).toContain("not an address");
  expect(relayProblem("wss://u:p@relay.example.org")).toContain("no password");
});

describe("kept sessions", () => {
  const kept = { room: "r_one1", title: "Login loop", folder: "acme", available: true, prompts: 2, people: 1, team: null, updated_at: "2026-11-16T10:00:00Z", running: false };

  test("the list is what the computer keeps, and an older daemon without one gives null", async () => {
    wire(() => json({ sessions: [kept] }));
    expect(await computerSessions(DAEMON)).toEqual([kept]);
    wire(() => json({ error: { code: "not_found", message: "no" } }, 404));
    expect(await computerSessions(DAEMON)).toBeNull();
  });

  test("continuing asks for that session by id, with a ticket and no body", async () => {
    const sent = wire(() => json({ room: "r_one1", guest_link: "wss://r/r_one1", host_link: "wss://r/r_one1?token=t", folder: "acme", title: null, agent: "" }, 201));
    expect((await resumeSession("r_one1", DAEMON)).room).toBe("r_one1");
    expect(sent[0]).toMatchObject({ path: "/v1/sessions/r_one1/resume", auth: "Bearer ticket-1", body: null });
  });

  test("a session that cannot be continued says why in words", async () => {
    wire(() => json({ error: { code: "folder_missing", message: "x" } }, 409));
    await expect(resumeSession("r_one1", DAEMON)).rejects.toSatisfy((error: unknown) => error instanceof DaemonError && daemonMessage(error).includes("folder"));
  });
});

describe("taking a room over", () => {
  test("sends the folder the person picked and their own link, and gets the new host's address back", async () => {
    const sent = wire(() => json({ room: "r_1", guest_link: "g", host_link: "wss://relay/r_1?token=new", folder: "app", title: null, agent: "", notes: ["the session was on commit abc1234"] }, 201));
    const room = await takeOverRoom("f_1", "wss://relay/r_1?token=mine", DAEMON);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.path).toBe("/v1/rooms/takeover");
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({ folder: "f_1", link: "wss://relay/r_1?token=mine" });
    expect(room.host_link).toBe("wss://relay/r_1?token=new");
    expect(room.notes).toEqual(["the session was on commit abc1234"]);
  });

  test("a host that could not take it over says why", async () => {
    wire(() => json({ error: { code: "host_failed", message: "nobody has offered you the host of this room" } }, 409));
    await expect(takeOverRoom("f_1", "wss://relay/r_1?token=mine", DAEMON)).rejects.toMatchObject({ code: "host_failed", message: "nobody has offered you the host of this room" });
  });
});
