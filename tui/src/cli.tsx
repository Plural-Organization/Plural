#!/usr/bin/env bun
import { userInfo } from "node:os";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { parseLink, pickTeamSession, SessionClient, TeamWatcher } from "@plural/client";
import pkg from "../package.json" with { type: "json" };
import { basename } from "node:path";
import { Shell } from "./Shell";
import { loadKeys, saveKeys } from "@plural/engine/credentials";
import { setExtras } from "@plural/engine/extras";
import { setTools } from "@plural/engine/tools";
import { setPresets, toConfig } from "@plural/engine/presets";
import { loadHistory, saveHistory } from "./history";
import { loadSettings, saveSettings } from "@plural/engine/settings";
import { freePort, HostUnavailable, runHostCommand, startLocalHost, type HostHandle } from "@plural/engine/host-process";
import { startProgress } from "./lib/progress";
import { ADDRESS_FLAGS, lanAddress, shareLaunch } from "@plural/engine/share";
import { agentEnv, planAgent } from "@plural/engine/agent";
import { Alerts } from "./alerts";
import { fixDashes } from "./args";
import { loadJoined, rejoinLink, rememberJoined } from "./joined";
import { emptyOptions, parseArgs, UsageError, type SessionOptions } from "@plural/engine/options";
import { pickSession } from "./picker";
import { chooseWorkFolder } from "./folder-dialog";
import { composePrompt, readStdin, runPrint } from "./print";
import { startupCommands } from "./startup";
import { runUpdate, skewNote, Updater } from "./update";
import { fetchSessions, leaveClosedTunnel, leaveTeam, loadTeam, teamProof, type Team } from "./team";
import { listSessions, resolveSession, type SessionInfo } from "@plural/engine/sessions";
import { openTeam, type TeamHosting } from "@plural/engine/team-host";
import { parseTunnelKind, startTunnel, TunnelUnavailable, type Tunnel } from "@plural/engine/tunnel";

const USAGE = `plural ${pkg.version}

usage
  plural [prompt]             start a session here and open it
  plural -r [id|title]        resume a session, pick one when none is named
  plural -c                   continue the latest session of this folder
  plural join <link>          join a session
  plural join @name           watch a teammate's session (plural ls lists them)
  plural update [--check]     install the latest version
  plural sessions [--json]    list your sessions
  plural rm <id>              delete a session
  plural import claude[:id]   start a session from your latest Claude Code one in this folder
  plural team create <name> [--relay <url>]  create a team (on the Plural relay unless --relay) and open its rooms
  plural team create <name> --tunnel cloudflared|ngrok  create a team behind a tunnel and open a session in it
  plural team join <code> [--relay <url>]  join a team (the Plural relay unless --relay) and open its rooms
  plural team list                    your teams (with plural login, the account's teams on other devices too)
  plural team use <name>              make another of your teams the current one
  plural login [--no-browser]  link this computer to your account (opens the browser to approve it)
  plural whoami|logout        show the account this computer is linked to, or forget it
  plural daemon               let the web client start rooms on this computer, in folders you choose
  plural remote on|pair|…     control this computer from your phone (plural remote for the list)
  plural relay|doctor|export  run the host's own commands

options
  -r, --resume [id|title]     resume a session
  -c, --continue              continue the latest session of this folder
  -n, --title <title>         name the session
  --workspace <dir>           project directory the agent works in
  --prompts open|review       who may prompt directly
  --chat mention|all          the agent answers only @plrl, or every message
  --name <name>               your display name
  --private                   in a team, keep this session to yourself
  --port <n>  --bind <addr>  --relay <url>  --public-url <url>
  --local                     stay on this machine, no relay
  --tunnel cloudflared|ngrok  share through a tunnel, the link carries its address
  -v, --version  -h, --help
`;

const progress = startProgress();

function fail(message: string): never {
  progress.done();
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function problem(error: unknown): string {
  return error instanceof UsageError || error instanceof HostUnavailable || error instanceof TunnelUnavailable ? error.message : String(error);
}

interface Target {
  link: string;
  room: string;
  guestLink: string | null;
  host: HostHandle | null;
  tunnel: Tunnel | null;
  note: string | null;
  joined: boolean;
  visiting: Team | null;
  shared: boolean;
}

function rejoin(link: string): Target {
  return { link, room: parseLink(link).room, guestLink: null, host: null, tunnel: null, note: null, joined: true, visiting: null, shared: false };
}

async function visit(spec: string): Promise<Target> {
  const team = loadTeam();
  if (team === null) {
    throw new UsageError("you are not in a team: plural team create or plural team join");
  }
  let card;
  try {
    card = pickTeamSession(await fetchSessions(team), team.profile.member.id, spec);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const endpoint = card.endpoints[0];
  if (endpoint === undefined) {
    throw new UsageError(`${card.owner}'s session has no address to join`);
  }
  return {
    link: endpoint.url,
    room: card.room,
    guestLink: null,
    host: null,
    tunnel: null,
    note: `watching ${card.owner} · ${card.repo}${card.branch ? ` · ${card.branch}` : ""}. You can read; ask them if you want to write`,
    joined: false,
    visiting: team,
    shared: false,
  };
}

async function resume(options: SessionOptions): Promise<{ hostArgs: string[]; join: string | null }> {
  const request = options.resume;
  if (request === null) {
    return { hostArgs: options.hostArgs, join: null };
  }
  const given = options.hostArgs.indexOf("--workspace");
  const folder = given === -1 ? process.cwd() : (options.hostArgs[given + 1] as string);
  const sessions = await listSessions();
  const joined = loadJoined();
  let info: SessionInfo;
  if (request.kind === "pick") {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      fail(sessions.length === 0 ? "no sessions yet" : sessions.map((entry) => `${entry.room}  ${entry.title}`).join("\n"));
    }
    const chosen = await pickSession(sessions, joined, folder);
    if (chosen === null) {
      process.exit(0);
    }
    if (chosen.kind === "joined") {
      return { hostArgs: options.hostArgs, join: rejoinLink(chosen.room) };
    }
    info = chosen.info;
  } else {
    try {
      info = resolveSession(request, sessions, folder);
    } catch (error) {
      const wanted = request.kind === "id" ? request.value.toLowerCase() : "";
      const room = wanted === "" ? undefined : joined.find((entry) => entry.room.toLowerCase().startsWith(wanted));
      if (room === undefined) {
        throw error;
      }
      return { hostArgs: options.hostArgs, join: rejoinLink(room) };
    }
  }
  const hostArgs = [...options.hostArgs, "--room", info.room];
  if (info.workspace !== null && !hostArgs.includes("--workspace")) {
    hostArgs.push("--workspace", info.workspace);
  }
  return { hostArgs, join: null };
}

async function start(options: SessionOptions, joinLink: string | null, name: string): Promise<Target> {
  if (joinLink !== null) {
    return joinLink.startsWith("@") ? await visit(joinLink) : rejoin(joinLink);
  }
  const kind = options.tunnel === null ? null : parseTunnelKind(options.tunnel);
  if (options.tunnel !== null && kind === null) {
    throw new UsageError("--tunnel takes cloudflared or ngrok");
  }
  const found = await resume(options);
  if (found.join !== null) {
    return rejoin(found.join);
  }
  const plain = found.hostArgs;
  if (kind !== null && ADDRESS_FLAGS.some((flag) => plain.includes(flag))) {
    throw new UsageError("--tunnel cannot be combined with --relay, --public-url, --bind or --local");
  }
  const sharing = options.private || plain.includes("--local") ? null : loadTeam();
  const named = [...plain, ...(sharing === null ? [] : ["--team"]), "--name", name];
  const portFlag = plain.indexOf("--port");
  const port = (portFlag === -1 ? 0 : Number(plain[portFlag + 1])) || (await freePort());
  let launch = shareLaunch(loadSettings(), named, port, lanAddress());
  if (sharing !== null && kind === null && !plain.some((flag) => ADDRESS_FLAGS.includes(flag))) {
    launch = { args: [...named, "--relay", sharing.profile.relay], note: `showing this session to ${sharing.profile.team_name}` };
  }
  let tunnel: Tunnel | null = null;
  if (kind !== null) {
    progress.step(`opening a ${kind} tunnel…`);
    tunnel = await startTunnel(kind, port);
    launch = {
      args: [...named, "--port", String(port), "--public-url", tunnel.url],
      note: `sharing through ${kind}: the invite links work while plural is running`,
    };
  }
  progress.step("starting the host…");
  try {
    const host = await startLocalHost(launch.args);
    return { link: host.hostLink, room: host.room, guestLink: host.guestLink, host, tunnel, note: launch.note, joined: false, visiting: null, shared: sharing !== null };
  } catch (error) {
    await tunnel?.stop();
    if (sharing !== null) {
      throw new UsageError(`${problem(error)}\nthe session is shared with ${sharing.profile.team_name}; plural --private starts one without the team`);
    }
    throw error;
  }
}

/** How long a takeover may take: the old host waits for its agent to be idle before it packs the session. */
const TAKEOVER_TIMEOUT_MS = 15 * 60_000;

/** A takeover that failed leaves the person where they were: in the room, with the reason on screen. */
function backToRoom(link: string, error: unknown): Target {
  return { ...rejoin(link), note: `could not take the host over: ${problem(error)}` };
}

/** Start a host that takes the room over from the host that offered it, and be that host. */
async function takingOver(link: string, name: string): Promise<Target> {
  // The agent works where this person says, not where the terminal happens to be.
  progress.done();
  const folder = await chooseWorkFolder();
  if (folder === null) {
    throw new Error("no folder was chosen, so the host stayed where it was");
  }
  progress.step("taking the host over…");
  const host = await startLocalHost(["--takeover", link, "--workspace", folder, "--name", name], TAKEOVER_TIMEOUT_MS);
  return {
    link: host.hostLink,
    room: host.room,
    guestLink: host.guestLink,
    host,
    tunnel: null,
    note: [`you are the host of this room now; its link is the same, and the agent works in ${folder}`, ...host.notes].join(". "),
    joined: false,
    visiting: null,
    shared: false,
  };
}

async function printOnce(options: SessionOptions, name: string): Promise<void> {
  if (options.tunnel !== null) {
    fail("--tunnel shares a session with people, -p runs alone. Drop one of them");
  }
  const prompt = composePrompt(options.prompt, await readStdin());
  if (prompt === "") {
    fail("-p needs a prompt: plural -p \"your question\", or pipe text into it");
  }
  // One question for one agent: nobody joins, so no room is opened on a relay unless one was named.
  if (!options.hostArgs.some((flag) => ADDRESS_FLAGS.includes(flag))) {
    options.hostArgs.push("--local");
  }
  const saved = loadSettings();
  let commands;
  try {
    commands = startupCommands(options);
  } catch (error) {
    fail(problem(error));
  }
  Object.assign(process.env, agentEnv(saved, options));
  let target: Target;
  try {
    target = await start(options, null, name);
  } catch (error) {
    fail(problem(error));
  }
  const host = target.host;
  // The catalog lives on the host: ask it before resolving the saved model choice.
  if (host !== null) {
    setPresets(await host.control.catalog());
  }
  let plan;
  try {
    plan = planAgent(saved, loadKeys(), options);
  } catch (error) {
    await host?.stop();
    fail(problem(error));
  }
  if (plan.problem !== null) {
    await host?.stop();
    fail(`${plan.problem}. Run plural once to set a model up, or pass --provider and set its key in the environment`);
  }
  const skew = host === null ? null : skewNote(pkg.version, host.version);
  if (skew !== null) {
    process.stderr.write(`warning: ${skew}\n`);
  }
  if (host !== null && plan.choice !== null) {
    const applied = await host.control.configure(toConfig(plan.choice, plan.key));
    if (!applied.ok) {
      await host.stop();
      fail(`could not use the model: ${applied.error ?? "unknown error"}`);
    }
  }
  const client = new SessionClient(parseLink(target.link), { name, client: { kind: "cli", version: pkg.version } });
  const interrupt = (): void => {
    client.close();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const code = await runPrint(client, { prompt, format: options.outputFormat, commands, room: target.room }, process.stdout, process.stderr);
  await host?.stop();
  process.exit(code);
}

/** Run a session, and the next one each time the person switches: a fork or /resume. */
async function run(options: SessionOptions, joinLink: string | null, name: string, hosting: TeamHosting | null = null): Promise<void> {
  let next = await runOne(options, joinLink, name, hosting);
  while (next !== null) {
    if ("takeover" in next) {
      next = await runOne({ ...options, prompt: null }, null, name, null, next.takeover);
    } else {
      const hostArgs = withoutFlags(options.hostArgs, ["--room", "--title", "--import"]);
      next = await runOne({ ...options, hostArgs, prompt: null, resume: { kind: "id", value: next.resume } }, null, name, null);
    }
  }
  process.exit(0);
}

/** Where the person goes when a session ends without quitting: another session this client hosts, or the host's seat they were offered. */
type Next = { resume: string } | { takeover: string };

/** `args` without each of these flags and the value it takes. */
function withoutFlags(args: string[], flags: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (flags.includes(args[index] as string)) {
      index += 1;
    } else {
      kept.push(args[index] as string);
    }
  }
  return kept;
}

/** One session, until the person quits (null) or switches to another session (its id). */
async function runOne(options: SessionOptions, joinLink: string | null, name: string, hosting: TeamHosting | null, takeover: string | null = null): Promise<Next | null> {
  if (options.print) {
    await printOnce(options, name);
    return null;
  }
  const left = hosting === null ? await leaveClosedTunnel() : null;
  if (left !== null) {
    process.stderr.write(`${left}\n`);
  }
  const settings = loadSettings();
  const alerts = new Alerts();
  const updater = new Updater({ current: pkg.version, execPath: process.execPath });
  void updater.check();
  let startup;
  try {
    startup = startupCommands(options);
  } catch (error) {
    fail(problem(error));
  }
  Object.assign(process.env, agentEnv(settings, options));
  let target: Target;
  try {
    target = takeover === null ? await start(options, joinLink, name) : await takingOver(takeover, name).catch((error: unknown) => backToRoom(takeover, error));
  } catch (error) {
    fail(problem(error));
  }
  const { host, tunnel } = target;
  // The catalog lives on the host: ask it before resolving the saved model choice.
  if (host !== null) {
    const [presets, sdks, installable] = await Promise.all([
      host.control.catalog(),
      host.control.extras(),
      host.control.tools?.() ?? Promise.resolve([]),
    ]);
    setPresets(presets);
    setExtras(sdks);
    setTools(installable);
  }
  let plan;
  try {
    plan = planAgent(settings, loadKeys(), options);
  } catch (error) {
    await host?.stop();
    await tunnel?.stop();
    await hosting?.stop();
    fail(problem(error));
  }
  tunnel?.onExit((reason) =>
    alerts.emit(
      "danger",
      `the ${options.tunnel} tunnel stopped (${reason.split("\n")[0]}). Links through it no longer work and nobody new can join. Quit and start plural again to get a new address.`,
    ),
  );
  hosting?.onLost((reason) =>
    alerts.emit("danger", `${reason.split("\n")[0]}. The team can no longer be reached and nobody new can join. Quit and run plural team create again.`),
  );
  let parsed;
  try {
    parsed = parseLink(target.link);
  } catch (error) {
    await host?.stop();
    await tunnel?.stop();
    await hosting?.stop();
    fail(error instanceof Error ? error.message : String(error));
  }

  const team = loadTeam();
  const watcher = team === null ? undefined : new TeamWatcher(team.profile, () => fetchSessions(team));
  watcher?.start();
  const keys = loadKeys();
  const control = host?.control ?? null;
  const skew = host === null ? null : skewNote(pkg.version, host.version);
  let startupNote: string | null = skew ?? target.note;
  if (control && plan.choice !== null) {
    if (plan.problem !== null) {
      startupNote = `could not use the model: ${plan.problem}. Open the settings (F2) to fix it.`;
    } else {
      progress.step(`loading the model (${plan.choice.preset})…`);
      const applied = await control.configure(toConfig(plan.choice, plan.key));
      if (!applied.ok) {
        startupNote = `could not use the model: ${applied.error ?? "unknown error"}. Open the settings (F2) to fix it.`;
      }
    }
  }
  const client = new SessionClient(parsed, {
    name,
    client: { kind: "tui", version: pkg.version },
    team: target.visiting === null ? undefined : (room, url) => teamProof(target.visiting as Team, url, room),
    onWelcome: target.joined ? ({ room, token }) => rememberJoined({ room, url: parsed.url, token, name }) : undefined,
  });
  progress.step("opening the session…");
  const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true });
  progress.done();
  const shared: HostHandle[] = [];
  const shareHost = async (folder: string): Promise<void> => {
    if (team === null) {
      throw new UsageError("you are not in a team: plural team create or plural team join");
    }
    const selected = planAgent(loadSettings(), loadKeys(), options);
    if (selected.problem !== null) {
      throw new UsageError(`could not use the model: ${selected.problem}`);
    }
    const handle = await startLocalHost(["--team", "--workspace", folder, "--relay", team.profile.relay, "--name", name]);
    try {
      if (selected.choice !== null) {
        const applied = await handle.control.configure(toConfig(selected.choice, selected.key));
        if (!applied.ok) {
          throw new UsageError(`could not use the model: ${applied.error ?? "unknown error"}`);
        }
      }
      shared.push(handle);
    } catch (error) {
      await handle.stop();
      throw error;
    }
  };
  let switchTo: Next | null = null;
  const quit = new Promise<void>((resolve) => {
    createRoot(renderer).render(
      <Shell
        team={team}
        shareHost={team === null ? undefined : shareHost}
        leave={team === null ? undefined : leaveTeam}
        watcher={watcher}
        home={basename(process.cwd())}
        connect={(card, member) =>
          new SessionClient(parseLink((card.endpoints[0] as { url: string }).url), {
            name,
            client: { kind: "tui", version: pkg.version },
            team: (room, url) => teamProof(member, url, room),
          })
        }
        app={{
          client,
          room: target.room,
          version: pkg.version,
          guestLink: target.guestLink,
          importUrl: target.host?.importUrl ?? null,
          teamLink: hosting?.joinCommand ?? null,
          sharing: target.host === null || target.shared,
          settings,
          onSettings: saveSettings,
          history: { initial: loadHistory(), save: (entries) => saveHistory(entries) },
          control,
          keys,
          onKeys: (preset, key, remember) => {
            const stored = loadKeys();
            if (remember && key !== "") {
              stored[preset] = key;
            } else {
              delete stored[preset];
            }
            saveKeys(stored);
          },
          startupNote,
          startup: target.joined ? [] : startup,
          initialPrompt: options.prompt,
          alerts,
          updater,
          splash: true,
          onQuit: () => {
            resolve();
          },
          onSwitch:
            host === null
              ? undefined
              : (room: string) => {
                  switchTo = { resume: room };
                  resolve();
                },
          // A person who joined a room can be offered its host: they take it from here, on this computer.
          onTakeOver:
            host === null
              ? (link: string) => {
                  switchTo = { takeover: link };
                  resolve();
                }
              : undefined,
        }}
      />,
    );
    process.on("SIGTERM", () => resolve());
    process.on("SIGINT", () => resolve());
  });
  await quit;
  // Taking a room over starts a host of its own; this client's seat in the room is not needed any more.
  const leaving = switchTo as Next | null;
  if (leaving !== null && "takeover" in leaving) {
    client.close();
  }
  watcher?.stop();
  renderer.destroy();
  await host?.stop();
  await tunnel?.stop();
  await hosting?.stop();
  await Promise.all(shared.map((handle) => handle.stop()));
  return switchTo;
}

function teamMemberName(): string {
  return loadTeam()?.profile.member.name ?? userInfo().username;
}

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs(fixDashes(process.argv.slice(2)));
  } catch (error) {
    fail(problem(error));
  }
  if (parsed.kind === "version") {
    process.stdout.write(`${pkg.version}\n`);
  } else if (parsed.kind === "help") {
    process.stdout.write(USAGE);
  } else if (parsed.kind === "selftest") {
    const probe = await createCliRenderer({ exitOnCtrlC: false, useMouse: false });
    probe.destroy();
    process.stdout.write("selftest ok\n");
    process.exit(0);
  } else if (parsed.kind === "update") {
    process.exit(await runUpdate({ check: parsed.check }, { current: pkg.version, execPath: process.execPath, out: process.stdout, err: process.stderr }));
  } else if (parsed.kind === "passthrough") {
    const child = runHostCommand(parsed.args);
    child.on("exit", (code) => process.exit(code ?? 0));
  } else if (parsed.kind === "team_host") {
    const name = parsed.member ?? userInfo().username;
    let hosting: TeamHosting;
    try {
      hosting = await openTeam(parsed, (text) => progress.step(text));
    } catch (error) {
      fail(problem(error));
    }
    await run({ ...emptyOptions(), displayName: name }, null, name, hosting);
  } else if (parsed.kind === "team_enter") {
    const child = runHostCommand(parsed.args);
    const code = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (status) => resolve(status ?? 1));
    }).catch((error: unknown) => fail(problem(error)));
    if (code !== 0) {
      process.exit(code);
    }
    const joined = loadTeam();
    if (joined === null) {
      fail("the team was made, but its profile was not saved");
    }
    const name = joined.profile.member.name;
    await run({ ...emptyOptions(), displayName: name }, null, name);
  } else if (parsed.kind === "join") {
    if (parsed.link === null) {
      fail("usage: plural join <link|@name> [--name <name>], or plural -r to go back to a room you were in");
    }
    await run(emptyOptions(), parsed.link, parsed.displayName ?? teamMemberName());
  } else {
    await run(parsed.options, null, parsed.options.displayName ?? teamMemberName());
  }
}

void main();
