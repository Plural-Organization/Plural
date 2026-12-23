# ADR 0022: the desktop app asks the daemon, over a local socket

Status: accepted. Part of ADR 0021 (one UI for web and desktop); the order of work was in
the internal v2 plan.

Since 0.4.10 (#299) the terminal client is gone and `plural-host` is named `plural`.

## Context

A client on a computer has to do things a page cannot: start a room in a folder, list and continue saved
sessions, set up the agent and its keys, link Telegram. The web client asks the local daemon (ADR 0014,
0015, 0020). The desktop app does the same things its own way: 58 IPC handlers in `electron/main.ts`, most
of them running `plural-host` as a child process or reading `~/.plural` with the TypeScript copies of
the agent setup. Every capability is written twice, and the two drift.

For one UI (ADR 0021) both clients need one way to ask. The daemon is the one that already has the rules
(who may ask, folders only by a system dialog, secrets that only go in), so the desktop app becomes its
second client. The question is how it proves who it is.

What the daemon does today (`daemon/app.py`, `daemon/guard.py`):

- It listens on `127.0.0.1:47831`. `LoopbackGuard` refuses a `Host` that is not loopback, an `Origin` that
  is not the web client, and a request with no `Origin` at all (except `/v1/status`).
- Everything else needs a ticket the accounts service signed for this computer's account, used once.
  Operations (`daemon/operations.py`) are shared by the web page and by paired phones.
- It refuses to start on a computer that is not linked to an account.

## Decision

**The desktop app talks to the daemon over a Unix socket, through one forwarding call in its main
process.** No token is invented.

### The channel

- The daemon also listens on `<state dir>/daemon.sock` (the same ASGI app, a second server). The state
  directory is created with mode 0700 and the socket with 0600, and the daemon refuses to bind it if the directory is open to others, so the file system lets only the same user in. A request on
  this socket is **local**: whoever can connect is the person at this computer.
- A request is local because of **which listener it arrived on**, set by a wrapper around that listener
  and never by anything in the request. The TCP listener stays as it is (Host, Origin, ticket); no header
  can turn a TCP request into a local one.
- The local channel does not need an account: `plural daemon` starts on a computer that is not linked,
  where the ticket routes answer `not_linked` (409) as they do now. The name a local request carries is
  the linked account's, or else the computer's user name.
- **Folders** stay opaque ids. The app's main process shows its own native dialog and tells the daemon the
  chosen path through a local-only route (`POST /v1/folders`), receiving an id. The page only ever holds
  ids, so a compromised page cannot start an agent in `/`.
- The main process connects after checking that the socket belongs to the current user (`uid`), and deletes
  a stale socket file only when nothing answers on it.

### The desktop side

- The renderer calls `engine.request(method, path, body)`. In the browser that is `fetch` with a ticket; in
  the desktop app it is **one IPC handler** (`plural:daemon`) that forwards over the socket. The typed
  functions on top (`startRoom`, `sessions`, `agent`, …) are one TypeScript implementation for both, in
  `client/`, taken from `web/src/lib/daemon.ts` and its hooks.
- The forwarding handler accepts only calls from the app's own window frame, only methods and paths of the
  daemon's route table (a pattern list, so a new route does not open itself), a bounded body, and no
  headers of the page's choosing. `POST /v1/folders` is not on that list; only the main process uses it.
- Operating-system features stay native, as ADR 0021 says: folder dialog, clipboard, tray, voice, reveal in
  Finder, saving and opening images, opening links, analytics, git actions on the session folder (the web
  has none), and the first-run engine install (with no engine there is no daemon).

### What moves and what goes

| desktop IPC today | after |
|---|---|
| sessions, hosted, stop, configure (room agent), catalog, agent key / forget / use / test / install / sign-in, teams list | exist in the daemon: the page calls them |
| Telegram connect / disconnect / forget | the daemon's bridges (`/v1/bridges`); `electron/telegram.ts` goes once they cover what it does (checked in slice 4) |
| start (with a saved session), whoami, login / logout | the daemon's `POST /v1/rooms`, `POST /v1/sessions/{room}/resume`, `/v1/account`; sign-in stays in a browser |
| delete a saved session | a new route, `DELETE /v1/sessions/{room}`, for the app only |
| touch (which room was looked at last, so the least recent is stopped when a fifth starts) | stays in the app, which stops its own rooms; the daemon only refuses past its limit |
| tunnel, LAN address, team hosting (`team-host*`, `tunnel-tools`, share modes) | **not migrated: they go away with v2** (ADR 0021 drops direct connections and key-only teams) |
| clipboard, tray, voice, reveal, images, links, analytics, git, folder dialog, engine install, MCP registry | stay native |

### Lifecycle

Today the app's hosts are its child processes and end when it quits. The daemon outlives its callers, so
rooms the app started would keep running. The app **stops the rooms it started when it quits** (it keeps
their ids and asks the daemon to stop them), which is today's behaviour; keeping rooms alive in the
background is a later choice, and the daemon already supports it.

If the daemon on the computer is older and has no socket, the app sees it in `/v1/status` and starts
the daemon of its own engine; it never kills a daemon it did not start.

## Threats

| Who | What they could do | What stops it |
|---|---|---|
| a web page in the person's browser | call the daemon | the socket is not reachable from a browser; TCP keeps its checks |
| another user on the same computer | use the TCP port | TCP routes need a ticket signed for the owner's account; the socket directory is 0700 and checked |
| a program of the same user | anything | already holds `~/.plural` (keys, host key); the socket adds no power |
| a compromised page in the app | call every daemon route through the forwarder | the path list and body limits; folders only by ids; no route returns a key or token (they only go in) |
| a program squatting the socket path | take the app's calls | the directory is the user's, 0700; the app checks the socket's owner before connecting |
| a TCP request pretending to be local | skip the ticket | locality is the listener, not a header |

Not covered: the same-user program and a compromised page that already uses what the app may do. Those are
the app's limits today too.

## Measured

The real daemon app on stubs (`tests/integration/test_daemon.py`'s setup), a Node client on one keep-alive
connection, a Mac, sequential requests (p50 / p99):

| call | p50 | p99 |
|---|---|---|
| `GET /v1/status` (no ticket) | 0.16 ms | 0.32 ms |
| `GET /v1/rooms` (ticket checked) | 0.25 ms | 0.33 ms |
| `GET /v1/sessions` (ticket checked, empty) | 0.31 ms | 0.51 ms |

The handler's own work dominates: listing 58 saved sessions takes 45 to 50 ms (180 ms the first time), and
`GET /v1/agent` takes 97 ms (it asks the installed agents about themselves). **Listing sessions the way the
app does it today, by starting `plural-host`, takes 0.34 to 0.42 s.** So the move makes that call about
seven times faster, and the transport costs 0.2 to 0.3 ms of it.

The socket, measured the same way on the real `plural daemon` (an empty data directory, no account), one
keep-alive connection each, the two transports interleaved (p50 / p99):

| call | TCP loopback | unix socket |
|---|---|---|
| `GET /v1/status` | 0.11 to 0.13 ms / 0.14 to 0.27 ms | 0.08 ms / 0.11 to 0.13 ms |
| `GET /v1/rooms` | needs a ticket | 0.14 ms / 0.17 ms |
| `GET /v1/sessions` (empty) | needs a ticket | 0.18 ms / 0.22 ms |

The socket is about a third faster than TCP and takes no ticket to check. Still not measured: Electron's
IPC (the renderer to main hop). Electron's binary was not downloaded for this; one hop through the main
process is expected to add well under a millisecond, and the slice that builds the forwarder measures it.

## Consequences

- One engine path: the web and the desktop app call the same routes, and a new capability is built once.
- 58 handlers become one forwarder plus the native ones; the TypeScript copies of the agent setup used only
  by the desktop app go when the terminal client does.
- The daemon gets a second listener and a local scope. It starts without a linked account.
- The daemon needs a few routes it lacks (register a folder, delete a session) and tests for each.
- The app depends on the daemon being there: it starts it, and with no engine installed it shows the
  install step first.

## Rejected

- **TCP with a token in a file, and the page calling the daemon with `fetch`.** The token must reach the
  page (any script in it can read it), the daemon needs CORS for the app's own origin, and a program that
  binds the port first receives the token unless there is also a challenge. The socket needs none of that.
- **Keep the IPC handlers.** Every capability written twice, for ever.
- **A random secret per launch handed to a daemon the app starts.** It fails when a daemon is already
  running (started from a terminal or by the web client), which is the usual case.

## Plan

1. The daemon: the socket listener, the local scope, start without a link, tests (a local request is
   accepted; a TCP request with a forged header is not; the socket is 0600; a stale socket is replaced).
   Measure the socket against TCP.
2. The daemon's missing routes: register a folder (local only), delete a session, and the start fields the
   app uses.
3. `client/`: the typed daemon calls over a transport, from `web/src/lib/daemon.ts`; the browser transport
   and the desktop one (the forwarder).
4. Desktop: move the handlers group by group (sessions and rooms, agent setup, Telegram), deleting each
   when its calls moved; the quit behaviour.

## Built

Slice 1 (the daemon):

- `daemon/channel.py`: a wrapper per listener marks every request `web` or `local` in the ASGI scope; an
  unmarked request is the web's. `LoopbackGuard` lets a local request through, and `Daemon.authorize` takes
  no ticket and no account from it (`person()` names who started a room: the linked account, or the
  computer's user).
- `daemon/local.py`: the socket. It refuses a directory that is not the user's or is open to others,
  replaces a socket a dead daemon left, never takes one that still answers, never removes a file that is
  not a socket, and refuses a path too long for `sun_path`. The socket is made with umask 0177 and mode
  0600 from the first moment (uvicorn would make it 0666, so it is bound here and handed over).
- `daemon/serve.py`: `DaemonServer` runs both listeners over one app. The app starts and stops with the
  port's server; the socket's server starts after it and stops before it. A socket that cannot be offered
  does not stop the daemon: it runs without it and says why.
- `plural daemon` starts on a computer that is not linked (the ticket routes answer `not_linked`) and takes
  `--socket` (`PLURAL_DAEMON_SOCKET`).
- Tests: a local request needs no ticket; the web port is not turned local by a header; the socket is
  0600 in a private directory and goes when the daemon stops; an unlinked computer serves its own apps; a
  room started on the socket carries the person's name; the socket's own cases (stale, live, not a socket,
  open directory, long path, umask left as it was).

Slice 2 (the routes the app needs):

- `POST /v1/folders { path }` (local only): the app chose a folder in its own dialog and names it by path;
  it must be absolute and an existing folder, and gets an id like a folder picked in the daemon's dialog.
  A page gets `403 local_only`, even with a good ticket.
- `DELETE /v1/sessions/{room}` (local only): ends the room first when this daemon hosts it, then removes the
  history. A session some other host still serves answers `409 session_busy`; one with no history left is
  already gone, which is not a failure.
- On the socket, `GET /v1/sessions` also says where a session worked (`workspace`), when it began, its host
  name and what it was forked from, and a project carries its `path`; `GET /v1/rooms` does the same for
  `project`. A page and a paired device get none of it, as before (a test holds the line).
- The start fields the app uses are the existing ones (`folder` by id, `agent`, `title`); the share modes
  are not carried over (see the table).

Slice 3 (one client for the daemon, two ways to reach it):

- `client/src/daemon/`: `createDaemon(transport)` has every call the web page made, with their types (moved
  from `web/src/lib/{daemon,agent,bridges}.ts`; `Project`, `Provider` and `Tool` became `DaemonProject`,
  `AgentProvider` and `AgentTool` there, and the web re-exports the old names), plus `registerFolder` and
  `deleteSession`. A `DaemonTransport` only sends `{ method, path, body }` and answers `{ status, body }`.
- `fetchTransport` (a page: the daemon's address and a header function, which the web fills with a fresh
  ticket per call) and `forwardTransport` (the desktop page: one function that reaches the main process;
  status 0 means the call was not made). The web's `lib/daemon.ts` keeps its functions, the ticket and
  the analytics, and its 216 tests pass unchanged.
- `engine/src/daemon-routes.ts` is the list of what a page may ask (deny by default): listed routes, one
  path segment per id, no query, no encoded slash or dot, a wait per route (a room start or an agent
  install waits on programs). Left out on purpose: `POST /v1/folders`, the daemon's own folder dialog,
  remote access. A test runs every call of the shared client against the list, both ways, so a new call
  cannot be forgotten.
- `engine/src/daemon-forward.ts` is what the main process does: check the call, check the socket (a
  socket, the user's, closed to others), send it with no header of the page's choosing, cap the request
  (64 KiB) and the answer (8 MiB), time out, and never throw (a call not made is status 0 with an error).
- The desktop's `plural:daemon` handler answers only the app's own main frame and calls `forward`; the
  preload and `platform.ts` expose it (`daemon()` is a `createDaemon` over the forwarder). The old
  handlers are still there: slice 4 moves the screens one group at a time.
- Run against the real daemon (an empty data directory): status, catalog (47 providers), bridges and the
  lists come back through the forwarder; `registerFolder`, `pickFolder` and remote access are refused to
  the page with `not_allowed`; the main process's own `registerFolder` works.

Slice 4 (the desktop app moves onto it, one group at a time), first part:

- `engine/src/daemon-start.ts`: `ensureDaemon` starts the daemon, detached, from the engine the app uses
  (log in the data directory) when nothing answers on the socket, and says what went wrong when it cannot.
  When the usual port is held by an older daemon, which has no socket, it asks for another port, so the web
  client keeps the one it knows; a daemon it did not start is never stopped. `forwardStarting` is `forward`
  that does this on the first call that finds nobody, once for calls that arrive together; a call the page may
  not make starts nothing. Tests run it against a stand-in daemon process.
- The agent setup (the providers, a key, the choice, the test, the install of an agent or its SDK, the
  sign-in) is on the shared client now: `state/agent.ts` gives the screens the `{ ok, message }` they showed
  before, and `Catalog`, `Preset` and the rest in `platform.ts` are the client's types, which gained the
  `tools` list the desktop screens use. Seven handlers, the preload entries and the main process's copy of
  the catalog are gone. Counting that an agent was set up (opt-in usage data) is one small message the
  page sends and the main process turns into the event, as it did.
- Run end to end with no daemon running and an older one on the usual port (this computer's own): the first
  call started a daemon on another port in about a second, and the catalog (47 providers, 10 tools), the
  test of the demo agent, a saved key and a changed choice all went through the forwarder.

Slice 4, second part: the rooms (decided with the owner: the sharing modes go now, in this repository's
desktop, which is the v2 line; v1 desktop releases still come from the `plural-code` repository).

- **Sharing on the local network, through a tunnel, and hosting a team through a tunnel are removed** from the
  desktop app: the tunnel dialog and menu, the "Sharing" settings page, the Welcome row, the team window's "No
  server? Host the team here" and "Hosted on this computer", and `Hosts`, `tunnels.ts` and `team-hosting.ts` in
  the main process. Every room goes through the relay, which is what the hub in ADR 0021 needs (since ADR 0038: every room others come to). The engine's
  `tunnel`, `team-host` and `share` modules stay for the terminal client until it goes.
- **Rooms, saved sessions and the model picker go through the daemon.** `state/rooms.ts` gives the screens the
  lists as before, from the shared client; the folder ids the engine gave are kept by path there. The main
  process's `plural:pick-folder` now shows the dialog **and** registers the path with the daemon
  (`POST /v1/folders`, which only it may call), so the page holds ids it cannot invent. Starting a new session
  in a folder the engine has not named since the daemon started (a remembered folder with no session in it)
  answers "Choose the folder again.", and the app opens the folder dialog at once and starts in the folder
  picked there.
- **The daemon gained `local` on `POST /v1/rooms`** (the socket only; a page gets `403 local_only`): a room
  with no relay and no team, on a port of its own, for what lending the agent needs, which was an unshared
  local session before. A room a terminal hosts is listed (`external`) and can be opened, not ended, from the
  app; deleting its session answers `session_busy`.
- **Rooms the app started end when it quits.** The main process notes the rooms its page started through the
  daemon (a start, a resume answered 201, a take-over) and ends them on quit or on `SIGINT`/`SIGTERM`, as the
  app always did. A resume the daemon answered 200 found the room running already and is not the app's.
  The Changes panel's git actions are limited to rooms the app started, as before; the daemon says where one
  works.
- Run end to end with a real daemon and a real host, offline: the main process registers a folder; the page
  starts a room that stays here by its id; the list gives its path; "quitting" ends it; two such rooms ran at
  once on two ports.

Still on the old path, and why:

- **Telegram** is no longer one of them: chat bridges are not part of Plural Workspaces (ADR 0021), so the
  app's connection was removed instead of moved.
- **Sign-in, account, teams.** They go through the command line and stay until the hub replaces them.
- **Engine install.** With no engine there is no daemon, so it stays native.

Run in the real app (Electron 44, an isolated profile and data directory, driven through its DevTools port):

- First start: the onboarding, the engine check, the account step, the AI step drawn from the daemon's catalog
  (the daemon was started by the app, on another port, because this computer's own older daemon held 47831),
  the demo agent's test through the forwarder, a provider that is not running answering with the engine's own
  sentence, and the main screen without the old Sharing row.
- Two saved sessions put in the data directory appeared under one project after a refresh; opening one
  continued it through the daemon (a room on the relay, the chat connected), its Invite menu holds only the
  relay's links, and quitting the app ended the room while the daemon went on, as decided.
- It showed a bug the tests had not: a session records its folder as given (`/tmp/x`) and the daemon names the
  room's folder with symlinks resolved (`/private/tmp/x`), so one project appeared twice. The daemon now says
  the resolved path when the app names a folder (`path` in the answer of `POST /v1/folders`), the session list
  uses the project's path when the folder is there, and a remembered folder that a session recorded under
  another path is folded into the same project. A test holds the contract.
- Not driven: the native folder dialog (a person's click), starting a room in a folder just chosen, the
  Telegram connection, and sign-in.

## Addendum: a folder left open is closed, and there is one daemon (2026-12-11)

The rule that the socket's folder is private stands, but it no longer ends in a daemon with no socket. A folder
the person owns and that an older version, a client or a restored backup left at `0755` is made `0700`
(`security/private.py`, used by the socket, the host and the session lock); a folder that belongs to someone
else, or that cannot be changed, still means no socket, and the daemon says why. TypeScript code that made
`~/.plural` with `mkdirSync(..., { recursive: true })` did leave it open, which is how the check failed for
people who had never done anything wrong.

A daemon without a socket looked to the app like no daemon, so it started another one, on another port because
the first held the usual one, every time the page asked. A person had 154 of them in an evening. Three changes
close that for any reason a socket may be missing:

- **One daemon per data directory.** `plural-host daemon` takes an exclusive lock on `daemon.lock` before it
  looks at any port, and leaves with "already running" when it cannot. The system lets the lock go when the
  process ends, however it ends.
- **A daemon the app started and could not reach is ended**, and the problem says why the daemon gave for
  having no socket.
- **A failed start is not repeated at once.** The same problem is returned for 30 seconds, then for longer, up
  to ten minutes, until a start works.
