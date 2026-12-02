import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { parseArgs, UsageError } from "@plural/engine/options";
import { createArgs, openTeam, relayArgs, resolvable, type TeamHostDeps } from "../src/team-host";
import type { Tunnel } from "../src/tunnel";

class FakeProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  signalCode: string | null = null;
  signals: string[] = [];

  kill(signal: string): boolean {
    this.signals.push(signal);
    this.finish(0);
    return true;
  }

  finish(code: number): void {
    if (this.exitCode === null) {
      this.exitCode = code;
      queueMicrotask(() => this.emit("exit", code));
    }
  }
}

const CREATED = JSON.stringify({ team: "kbtu", relay: "wss://calm.example.dev", code: "tm-abcde-fghj2", minutes: 60 });

function harness(options: { createStatus?: number; listening?: boolean; printed?: string; answers?: boolean[] } = {}) {
  const started: { args: string[]; child: FakeProcess }[] = [];
  const tunnel = { stopped: false, exit: null as ((reason: string) => void) | null };
  const deps: TeamHostDeps = {
    freePort: async () => 4321,
    teamsFile: () => "/data/teams.db",
    listening: async () => options.listening ?? true,
    answering: async () => (options.answers ?? [true]).shift() ?? true,
    run: (args) => {
      const child = new FakeProcess();
      started.push({ args, child });
      if (args[0] === "team") {
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from(options.printed ?? CREATED));
          child.finish(options.createStatus ?? 0);
        });
      }
      return child as unknown as ChildProcess;
    },
    startTunnel: async (): Promise<Tunnel> => ({
      url: "wss://calm.example.dev",
      stop: async () => {
        tunnel.stopped = true;
      },
      onExit: (listener) => {
        tunnel.exit = listener;
      },
    }),
  };
  return { deps, started, tunnel };
}

const REQUEST = { name: "kbtu", tunnel: "ngrok", member: null };

describe("plural team create --tunnel", () => {
  test("the arguments become a team host request", () => {
    expect(parseArgs(["team", "create", "kbtu", "--tunnel", "ngrok", "--as", "Vlad"])).toEqual({
      kind: "team_host",
      name: "kbtu",
      tunnel: "ngrok",
      member: "Vlad",
    });
    expect(parseArgs(["team", "create", "kbtu", "--tunnel=cloudflared"])).toMatchObject({ kind: "team_host", tunnel: "cloudflared" });
  });

  test("without a tunnel the host creates the team and the session opens after it", () => {
    expect(parseArgs(["team", "create", "kbtu", "--relay", "wss://r.example"])).toEqual({
      kind: "team_enter",
      args: ["team", "create", "kbtu", "--relay", "wss://r.example"],
    });
    expect(parseArgs(["team", "create", "kbtu", "--json"])).toMatchObject({ kind: "passthrough" });
  });

  test("a relay of your own, a missing name and a stray word are refused", () => {
    expect(() => parseArgs(["team", "create", "kbtu", "--tunnel", "ngrok", "--relay", "wss://r.example"])).toThrow(UsageError);
    expect(() => parseArgs(["team", "create", "--tunnel", "ngrok"])).toThrow(UsageError);
    expect(() => parseArgs(["team", "create", "kbtu", "extra", "--tunnel", "ngrok"])).toThrow(UsageError);
    expect(() => parseArgs(["team", "create", "kbtu", "--tunnel", "ngrok", "--nope"])).toThrow(UsageError);
  });

  test("the relay is started behind one proxy and the team is made on the tunnel address", () => {
    expect(relayArgs(4321, "/data/teams.db")).toEqual(["relay", "--teams", "/data/teams.db", "--port", "4321", "--proxy-hops", "1", "--teams-per-owner", "1000"]);
    expect(createArgs(REQUEST, "wss://calm.example.dev")).toEqual(["team", "create", "kbtu", "--relay", "wss://calm.example.dev", "--json"]);
    expect(createArgs({ ...REQUEST, member: "Vlad" }, "wss://x")).toEqual(["team", "create", "kbtu", "--relay", "wss://x", "--json", "--as", "Vlad"]);
  });

  test("the team is open and the join command is ready once the tunnel is up", async () => {
    const { deps, started, tunnel } = harness();
    const steps: string[] = [];
    const hosting = await openTeam(REQUEST, (text) => steps.push(text), deps);
    expect(started.map((entry) => entry.args[0])).toEqual(["relay", "team"]);
    expect(steps).toEqual(["starting the team's relay…", "opening a ngrok tunnel…", "waiting for the tunnel to answer…", "creating the team…"]);
    expect(hosting.joinCommand).toBe("plural team join tm-abcde-fghj2 --relay wss://calm.example.dev");
    expect(hosting.minutes).toBe(60);
    expect(tunnel.stopped).toBe(false);
    await hosting.stop();
    expect(tunnel.stopped).toBe(true);
    expect(started[0]?.child.signals).toEqual(["SIGTERM"]);
  });

  test("closing disbands the team while the relay and the tunnel still answer", async () => {
    const { deps, started, tunnel } = harness();
    const run = deps.run;
    const stoppedAtDisband: boolean[] = [];
    deps.run = (args, stdio) => {
      if (args[1] === "disband") {
        stoppedAtDisband.push(tunnel.stopped);
      }
      return run(args, stdio);
    };
    const hosting = await openTeam(REQUEST, undefined, deps);
    await hosting.stop();
    expect(started.map((entry) => entry.args.slice(0, 3))).toEqual([expect.arrayContaining(["relay"]), expect.arrayContaining(["team"]), ["team", "disband", "--yes"]]);
    expect(stoppedAtDisband).toEqual([false]);
    expect(tunnel.stopped).toBe(true);
  });

  test("a team that was never made is not disbanded", async () => {
    const { deps, started } = harness({ createStatus: 1, printed: "no" });
    await expect(openTeam(REQUEST, undefined, deps)).rejects.toThrow();
    expect(started.some((entry) => entry.args[1] === "disband")).toBe(false);
  });

  test("the team is created only once the tunnel answers", async () => {
    const { deps, started } = harness({ answers: [false, false, true] });
    const hosting = await openTeam(REQUEST, undefined, deps);
    expect(started.map((entry) => entry.args[0])).toEqual(["relay", "team"]);
    await hosting.stop();
  });

  test("a team that cannot be made stops everything and says why", async () => {
    const { deps, tunnel, started } = harness({ createStatus: 1, printed: "You are already in kbtu." });
    await expect(openTeam(REQUEST, undefined, deps)).rejects.toThrow("You are already in kbtu.");
    expect(tunnel.stopped).toBe(true);
    expect(started[0]?.child.signals).toEqual(["SIGTERM"]);
  });

  test("an answer that is not JSON is refused", async () => {
    const { deps } = harness({ printed: "Team kbtu created" });
    await expect(openTeam(REQUEST, undefined, deps)).rejects.toThrow("could not read the new team");
  });

  test("a tunnel that drops is reported to whoever listens, even late", async () => {
    const { deps, tunnel } = harness();
    const hosting = await openTeam(REQUEST, undefined, deps);
    const early: string[] = [];
    hosting.onLost((reason) => early.push(reason));
    tunnel.exit?.("ngrok exited with code 1\nlog line");
    expect(early).toEqual(["the ngrok tunnel stopped (ngrok exited with code 1)"]);
    const late: string[] = [];
    hosting.onLost((reason) => late.push(reason));
    expect(late).toEqual(early);
    await hosting.stop();
  });

  test("a relay that dies at the start is reported with its own words", async () => {
    const { deps, started } = harness({ listening: false });
    const done = openTeam(REQUEST, undefined, deps);
    await Bun.sleep(20);
    const relay = started[0]?.child as FakeProcess;
    relay.stderr.emit("data", Buffer.from("address already in use"));
    relay.finish(1);
    await expect(done).rejects.toThrow("address already in use");
  });
});

describe("a quick tunnel's name", () => {
  const answers = (...results: ("found" | "missing" | "unknown")[]) => async () => results.shift() ?? "found";

  test("is not looked up by the system until its name servers know it", async () => {
    const lookup = answers("missing", "missing", "found", "missing");
    expect(await resolvable("early.trycloudflare.com", lookup)).toBe(false);
    expect(await resolvable("early.trycloudflare.com", lookup)).toBe(false);
    expect(await resolvable("early.trycloudflare.com", lookup)).toBe(true);
    // Once known, it stays known without asking again.
    expect(await resolvable("early.trycloudflare.com", lookup)).toBe(true);
  });

  test("is left to the system resolver where the name servers cannot be reached", async () => {
    const lookup = answers("unknown", "missing");
    expect(await resolvable("blocked.trycloudflare.com", lookup)).toBe(true);
    // An unknown answer is not remembered: the next poll asks again.
    expect(await resolvable("blocked.trycloudflare.com", lookup)).toBe(false);
  });
});
