import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonSocketPath, DOOR_HEADER, doorProof, forward, MAX_REPLY_BYTES, MAX_REQUEST_BYTES, readDoor, sendTrusted, socketProblem } from "../src/daemon-forward";

// These stand a Unix socket in for the daemon, or check file modes: Windows has a door file, with its own tests.
const ON_WINDOWS = process.platform === "win32";

// A socket path is short (104 bytes on a Mac), so the folder is made right under the temporary one.
let folder = "";
let socket = "";
let server: Server | null = null;
let seen: { method: string; url: string; body: string; headers: IncomingMessage["headers"] }[] = [];
let handler: (request: IncomingMessage, response: ServerResponse) => void = () => undefined;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "pl-"));
  socket = join(folder, "daemon.sock");
  seen = [];
  handler = (_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ rooms: [] }));
  };
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server === null ? resolve() : server.close(() => resolve())));
  server = null;
  rmSync(folder, { recursive: true, force: true });
});

async function daemon(mode = 0o600): Promise<void> {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", body: Buffer.concat(chunks).toString(), headers: request.headers });
      handler(request, response);
    });
  });
  await new Promise<void>((resolve) => server!.listen(socket, resolve));
  chmodSync(socket, mode);
}

const error = (reply: { body: unknown }): string => (reply.body as { error: { code: string } }).error.code;

describe.skipIf(ON_WINDOWS)("the socket's path", () => {
  test("it is daemon.sock in the data folder, or where PLURAL_DAEMON_SOCKET says", () => {
    expect(daemonSocketPath({ PLURAL_DATA_DIR: "/data/plural" })).toBe("/data/plural/daemon.sock");
    expect(daemonSocketPath({ PLURAL_DATA_DIR: "/data/plural", PLURAL_DAEMON_SOCKET: "/run/p.sock" })).toBe("/run/p.sock");
  });
});

describe.skipIf(ON_WINDOWS)("a call the page may make", () => {
  test("goes to the daemon and its answer comes back", async () => {
    await daemon();
    const reply = await forward({ method: "GET", path: "/v1/rooms" }, { socket });
    expect(reply).toEqual({ status: 200, body: { rooms: [] } });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", url: "/v1/rooms", body: "" });
  });

  test("carries a body as JSON and nothing the page chose as a header", async () => {
    await daemon();
    handler = (_request, response) => {
      response.statusCode = 201;
      response.setHeader("content-type", "application/json");
      response.end('{"room":"r_1"}');
    };
    const reply = await forward({ method: "POST", path: "/v1/rooms", body: { folder: "f_1" }, headers: { authorization: "Bearer x", origin: "https://evil.example" } }, { socket });
    expect(reply).toEqual({ status: 201, body: { room: "r_1" } });
    expect(seen[0]!.body).toBe('{"folder":"f_1"}');
    expect(seen[0]!.headers["content-type"]).toBe("application/json");
    expect(seen[0]!.headers["authorization"]).toBeUndefined();
    expect(seen[0]!.headers["origin"]).toBeUndefined();
  });

  test("the one header a page may ask for is the idempotency key, in the hub's shape", async () => {
    await daemon();
    handler = (_request, response) => response.end("{}");
    await forward({ method: "POST", path: "/v1/hub/orgs", body: { name: "A" }, idempotencyKey: "create-once" }, { socket });
    expect(seen[0]!.headers["idempotency-key"]).toBe("create-once");
    for (const idempotencyKey of ["short", "with space in it", "line\r\nbreak-1234", 12345678]) {
      expect(await forward({ method: "POST", path: "/v1/hub/orgs", idempotencyKey }, { socket })).toMatchObject({ status: 0 });
    }
    expect(seen.length).toBe(1);
  });

  test("an answer with no content, a body that is not JSON and the daemon's refusals", async () => {
    await daemon();
    handler = (_request, response) => {
      response.statusCode = 204;
      response.end();
    };
    expect(await forward({ method: "DELETE", path: "/v1/rooms/r_1" }, { socket })).toEqual({ status: 204, body: undefined });
    handler = (_request, response) => response.end("<html>not json</html>");
    expect(await forward({ method: "GET", path: "/v1/rooms" }, { socket })).toEqual({ status: 200, body: undefined });
    handler = (_request, response) => {
      response.statusCode = 409;
      response.setHeader("content-type", "application/json");
      response.end('{"error":{"code":"session_busy","message":"m"}}');
    };
    const refused = await forward({ method: "DELETE", path: "/v1/sessions/r_1" }, { socket });
    expect(refused.status).toBe(409);
    expect((refused.body as { error: { code: string } }).error.code).toBe("session_busy");
  });
});

describe.skipIf(ON_WINDOWS)("a call the page may not make never reaches the daemon", () => {
  test("a route that is not listed, a path that goes round the list, a body that is not JSON", async () => {
    await daemon();
    const refusals = [
      { method: "POST", path: "/v1/folders", body: { path: "/" } },
      { method: "GET", path: "/v1/unknown" },
      { method: "DELETE", path: "/v1/rooms/%2e%2e" },
      { method: "GET", path: "/v1/rooms?x=1" },
      { method: "GET", path: "http://127.0.0.1/v1/rooms" },
      { method: 1, path: "/v1/rooms" },
      { method: "GET", path: 5 },
      "GET /v1/rooms",
      null,
    ];
    for (const asked of refusals) {
      const reply = await forward(asked, { socket });
      expect(reply.status).toBe(0);
      expect(["not_allowed", "bad_request"]).toContain(error(reply));
    }
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(error(await forward({ method: "POST", path: "/v1/rooms", body: circular }, { socket }))).toBe("bad_request");
    expect(seen).toHaveLength(0);
  });

  test("a request that is too large", async () => {
    await daemon();
    const reply = await forward({ method: "PUT", path: "/v1/agent/key", body: { preset: "p", key: "k".repeat(MAX_REQUEST_BYTES) } }, { socket });
    expect([reply.status, error(reply)]).toEqual([0, "too_large"]);
    expect(seen).toHaveLength(0);
  });
});

describe.skipIf(ON_WINDOWS)("the daemon's answer", () => {
  test("one that is too large is dropped", async () => {
    await daemon();
    handler = (_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ blob: "x".repeat(MAX_REPLY_BYTES) }));
    };
    const reply = await forward({ method: "GET", path: "/v1/rooms" }, { socket });
    expect([reply.status, error(reply)]).toEqual([0, "too_large"]);
  });

  test("one that never comes is an error after the wait", async () => {
    await daemon();
    handler = () => undefined;
    const reply = await forward({ method: "GET", path: "/v1/status" }, { socket, timeoutMs: 150 });
    expect([reply.status, error(reply)]).toEqual([0, "timeout"]);
  });
});

describe.skipIf(ON_WINDOWS)("a socket that is not the user's own", () => {
  test("no engine running is said as such", async () => {
    expect(socketProblem(socket)).toContain("not running");
    const reply = await forward({ method: "GET", path: "/v1/rooms" }, { socket });
    expect([reply.status, error(reply)]).toEqual([0, "unreachable"]);
  });

  test("a socket open to others is not used", async () => {
    await daemon(0o666);
    expect(socketProblem(socket)).toContain("open to other users");
    expect((await forward({ method: "GET", path: "/v1/rooms" }, { socket })).status).toBe(0);
    expect(seen).toHaveLength(0);
  });

  test("a socket of another user is not used", async () => {
    await daemon();
    const mine = process.getuid?.() ?? 0;
    expect(socketProblem(socket, mine + 1)).toContain("another user");
    expect(socketProblem(socket, mine)).toBeNull();
    expect((await forward({ method: "GET", path: "/v1/rooms" }, { socket, uid: mine + 1 })).status).toBe(0);
    expect(seen).toHaveLength(0);
  });

  test("a file that is not a socket is not used", () => {
    writeFileSync(socket, "x", { mode: 0o600 });
    expect(socketProblem(socket)).toContain("not a socket");
  });
});

describe.skipIf(ON_WINDOWS)("the main process's own calls", () => {
  test("may name a route a page may not, and carry no header", async () => {
    await daemon();
    handler = (_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end('{"folder":"f_1","name":"app"}');
    };
    const reply = await sendTrusted({ method: "POST", path: "/v1/folders", body: { path: "/Users/a/app" }, headers: { authorization: "x" } }, { socket });
    expect(reply).toEqual({ status: 200, body: { folder: "f_1", name: "app" } });
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/folders", body: '{"path":"/Users/a/app"}' });
    expect(seen[0]!.headers["authorization"]).toBeUndefined();
  });

  test("still names a route of the daemon and nothing else, and has the same limits", async () => {
    await daemon();
    for (const path of ["/etc/passwd", "v1/rooms", "http://127.0.0.1/v1/rooms", "/v1/rooms?x=1", "/v1/ro oms", "/"]) {
      expect(error(await sendTrusted({ method: "GET", path }, { socket }))).toBe("bad_request");
    }
    expect(error(await sendTrusted({ method: "POST", path: "/v1/folders", body: { path: "p".repeat(MAX_REQUEST_BYTES) } }, { socket }))).toBe("too_large");
    expect(seen).toHaveLength(0);
  });

  test("a socket that is not the user's own is not used", async () => {
    await daemon(0o666);
    expect((await sendTrusted({ method: "GET", path: "/v1/rooms" }, { socket })).status).toBe(0);
    expect(seen).toHaveLength(0);
  });
});

describe("a door file, where the path holds no socket (Windows)", () => {
  const SECRET = "s".repeat(43);
  const windows = { platform: "win32" };

  // What the program behind the port knows; an impostor's differs from what the door file says.
  let held = SECRET;

  async function behindDoor(secret = SECRET): Promise<void> {
    held = SECRET;
    server = createServer((request, response) => {
      if (request.url === "/door/proof") {
        response.setHeader("content-type", "text/plain");
        response.end(doorProof(held, String(request.headers["x-plural-door-nonce"])));
        return;
      }
      seen.push({ method: request.method ?? "", url: request.url ?? "", body: "", headers: request.headers });
      // The daemon's own guard: nothing without the secret.
      if (request.headers[DOOR_HEADER] !== SECRET) {
        response.statusCode = 401;
        response.end(JSON.stringify({ error: { code: "no_secret" } }));
        return;
      }
      handler(request, response);
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    writeFileSync(socket, JSON.stringify({ port, secret }));
  }

  test("a call goes to the port the file names, with its secret", async () => {
    await behindDoor();
    const reply = await forward({ method: "GET", path: "/v1/rooms" }, { socket, ...windows });
    expect(reply).toEqual({ status: 200, body: { rooms: [] } });
    expect(seen[0]?.headers[DOOR_HEADER]).toBe(SECRET);
  });

  test("the file is read for each call, so a daemon that started again is found", async () => {
    // A door left by a daemon that is gone: whoever has the port now does not hold its secret.
    await behindDoor("old-secret-of-a-daemon-that-is-gone-000000");
    expect(error(await forward({ method: "GET", path: "/v1/rooms" }, { socket, ...windows }))).toBe("unreachable");
    expect(seen).toHaveLength(0);
    const { port } = server!.address() as { port: number };
    writeFileSync(socket, JSON.stringify({ port, secret: SECRET }));
    expect((await forward({ method: "GET", path: "/v1/rooms" }, { socket, ...windows })).status).toBe(200);
  });

  test("no file, or one that is not a door, is an engine that is not running", async () => {
    expect(socketProblem(socket, null, "win32")).toContain("not running");
    for (const content of ["", "not json", JSON.stringify({ port: 0, secret: SECRET }), JSON.stringify({ port: 8080, secret: "short" }), JSON.stringify({ port: "8080", secret: SECRET })]) {
      writeFileSync(socket, content);
      expect(readDoor(socket)).toBeNull();
      expect(error(await forward({ method: "GET", path: "/v1/rooms" }, { socket, ...windows }))).toBe("unreachable");
    }
  });

  test("a program on the door's port that does not hold the secret is sent nothing", async () => {
    await behindDoor();
    held = "another-program-took-the-port-000000000000";
    const reply = await sendTrusted({ method: "POST", path: "/v1/folders", body: { path: "/home/me/work" } }, { socket, ...windows });
    expect(error(reply)).toBe("unreachable");
    // Not the secret, not the request: the proof is asked for first and it failed.
    expect(seen).toHaveLength(0);
  });

  test("a call's body arrives over the connection that proved itself", async () => {
    await behindDoor();
    handler = (_request, response) => response.end(JSON.stringify({ folder: "f_1" }));
    const reply = await sendTrusted({ method: "POST", path: "/v1/folders", body: { path: "/home/me/work" } }, { socket, ...windows });
    expect(reply).toEqual({ status: 200, body: { folder: "f_1" } });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers[DOOR_HEADER]).toBe(SECRET);
  });

  test("the secret goes over no connection but the proven one", async () => {
    await behindDoor();
    let connections = 0;
    server!.on("connection", () => (connections += 1));
    expect((await forward({ method: "GET", path: "/v1/rooms" }, { socket, ...windows })).status).toBe(200);
    expect(connections).toBe(1);
  });

  test("a door whose daemon is gone cannot be reached", async () => {
    await behindDoor();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    expect(error(await forward({ method: "GET", path: "/v1/rooms" }, { socket, ...windows, timeoutMs: 2000 }))).toBe("unreachable");
  });
});
