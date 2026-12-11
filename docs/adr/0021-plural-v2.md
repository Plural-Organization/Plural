# ADR 0021: Plural v2: organizations, channels and rooms

Status: accepted. The working plan, with the reasoning behind each choice, the phases and the
open checks, is [`docs/plans/plural-v2.md`](../plans/plural-v2.md) (in Russian).

Name: the product stays Plural. v2 is **Plural Workspaces**, with the working codename **Atrium** (a
test name, not final). "Workspace" already means a project folder in the host's code, so this ADR and
the code call the new things organization, channel and room.

## Context

Plural v1 is one room around one agent. The agent runs on the host's computer, teammates join with a
link, and a team (ADR 0007, 0016) is a list of people on a relay. It has grown pieces that reach across
rooms (briefings, `ask_session`, teammate agents, handover, remote control), but all of them hang off a
single session: a request waits in that session's inbox, a team is a flat list of live sessions, and
nothing outlives the host's laptop.

We want a product for a team working with its agents: organizations, channels by domain, rooms inside
them, shared context that agents use, and a way to send work to a colleague. That needs
state that does not belong to any one computer, a way to build the agent's context in layers, and one
client instead of three (terminal, web and the desktop app each carry their own UI and logic).

## Decision

### Shape

- **Organization** (the current team, renamed): people, who are accounts. Invited by link or code. A member sees every channel and every shared room at once. Roles: owner, admin, member.
- **Channel**: a domain of work (backend, frontend, business). It holds shared context, MCP
  declarations, skills and a list of rooms. It is **not** a repository: a repo list is an optional hint.
- **Room**: the current session. `private` (the owner and who they invite) or `shared` (the channel
  sees its card and can join or pull from it). Not the same as the prompt modes `open` and `review`
  (ADR 0004), which stay as they are. Several people in one room stays exactly as in v1.
- A person's own private room lives outside the channels.

### Three planes

- **Hub** (new, closed): organizations, channels, the registry of shared rooms (offline ones too), room cards,
  each person's inbox, channel context, presence. It is part of one backend with accounts. The relay
  stays a thin realtime transport and keeps no state. ADR 0023 defines the ownership hierarchy and
  the boundary inside that backend.
- **Host** (as today, open): the agent runs on the person's computer under their own keys, and the host
  decides what the agent may do and what leaves the computer. No cloud rooms in v2.0.
- **Clients** (open): one UI for web and desktop.

### Context is built in layers

Platform, organization, channel, project (`AGENTS.md`), room, and what was pulled in. Order is stable for
prompt caching, every layer has a token budget, and the agent gets a table of contents plus tools to read
more, not a dump. More specific wins. What was pulled from another room or from channel notes is data
from other people, tagged with its source, and never widens what the agent may do.

- Channel context is **pinned** (short, always in the prompt, edited by editors: admins and the channel's
  creator) or **notes** (a log read on demand; anyone proposes an entry, an editor accepts it). Knowledge
  about code stays in the repo; the channel holds what the repo does not.
- A room does not merge into channel context by itself. Only what a person accepts goes in.
- **Room card**: a mechanical part without a model (last prompts, changed files, branch, status), and a
  model summary built after a pause, incrementally, on the fast model and the owner's key, switchable to
  manual or off. `private` rooms have no card.
- **Pull** has three depths: the card, a briefing on a question (the host's model, host online), and
  chosen pieces of history.

### Sending work to a person

An inbox item (`message`, `ask`, `task`, `review`) goes to a **person**, optionally naming a room. The
receiver, wherever they are, can start it now, queue it after the current run, put it in a new room
forked with the sender's context, answer, ask their own agent to check and draft a reply, snooze or
decline. A task from a colleague never gets auto-approval for writes or commands: it runs under the
receiver's policy like any guest prompt (ADR 0004).

### Whose agent runs in a room

- **Continue in my own room** (a fork seeded with the card, or with the log in `full`): the default.
- **Take the seat** (ADR 0019): unchanged; the old host must be online. Handover while the owner is
  offline is not part of v2.0 (it needs a standby, which `full` storage makes possible later).
- **Lend my agent** (teammate): unchanged.

### Storage, chosen by the organization's owner

- `summaries`: the hub keeps context, cards and inboxes; room logs stay with the owner.
- `full`: the hub also keeps a copy of the log of shared rooms, so a deep pull works while the host sleeps.
  Only events every member may see are uploaded, after a pass for secrets. A deep pull is then done by the
  puller's own agent, since the hub holds no model keys.
- Private rooms are never uploaded in either mode. Changing `full` to `summaries` deletes the logs.
- When a person leaves, what the team learned stays (cards and shared logs go to the organization);
  private rooms and personal data are deleted.

### MCP, skills

A channel (or the organization) declares which MCP servers and skills the team uses; the hub stores the
declaration, never a secret. Each person connects with their own credentials, kept on their computer, and
can have personal servers besides. A command-type (stdio) declaration runs a command on each member's
computer, so only admins declare it, each person approves the exact command, and a changed declaration
asks again. A channel can only tighten a tool's rules (`ask`, `deny`), never grant auto-approval.

### Open code, closed server

- **Self-hosting is dropped.** A member is an account; key-only teams, the direct-connection mode and
  the relay without accounts go. The hub, the relay and accounts are closed and run only by us.
- **Open (GPL-3.0):** the host, the clients (web, desktop), the protocol and the client library. The host
  is open so that "a private room never leaves your computer" can be checked in code: everything that
  uploads lives in one module, with tests that private rooms and other people's approvals are not sent.
- Existing GPL releases stay GPL and can be forked. Closing the server code needs the written consent of
  its authors (commits are signed off under the DCO, not a CLA) and a CLA from now on.

### One UI, one repository

- The shared UI is built **on the desktop app's UI** (`plural-code`), and `web/` is built from the same
  code. The desktop's copied `client/` and the engine helpers it takes from `tui/` become workspaces; the
  helpers move out of `tui/` first, and the TUI is removed in the last phase.
- The engine goes through the **local daemon** (ADR 0014, 0020) for both web and desktop; the daemon
  gets a local secret for the desktop app in place of the web ticket. Operating-system features (folder
  dialog, clipboard, tray, voice) stay in a native layer.
- Two repositories: a public monorepo (host, client library, UI, desktop shell, a fake server for tests)
  and a private one for the relay and the backend.

### Platforms and migration

macOS desktop; Windows and Linux through the web. A phone signs in with Google, sees the person's
organizations and can read and answer in colleagues' rooms, but not create an organization. Notifications:
the desktop app; mobile push later. Chat bridges (Telegram, Discord) are not part of it: people work in
Plural itself, with its own messaging. Migration is a cutover with no support period for
v1: a last v1 release announces the date, old clients get a clear error afterwards, key-only teams are not
carried over, and saved sessions are imported as rooms.

## Consequences

- Teams, members and the room registry move from the relay's SQLite to the hub; the relay keeps no state.
  (Since then the relay keeps one small table, optional: which key and account hold each room, so a
  signed-in host keeps its room while away. See `docs/self-hosting.md`, "Rooms stay with their host".)
- Inbox moves from a session's state to the hub; `peer.ask` and teammate delegation become inbox kinds.
- `ContextBuilder` grows layers (`ORG`, `CHANNEL`, `PULLED`) and budgets, and needs an evaluation set
  before release, including one that pulled-in text cannot instruct the agent.
- The hub sees cards, channel context and, in `full`, the logs of shared rooms in plain text. Open clients
  and an open host make the client side checkable, not the server; end-to-end encryption of room traffic
  is the next large step.
- The relay's end-to-end tests need a real server, so a public fake server by contract stands in for
  contributors and CI.
- Everything people on self-hosted relays have today stops working at the cutover.

## Rejected

- **Channel = repository.** A business channel has no code and a backend can span several repos.
- **Rooms merge into channel context automatically.** Noise and one wrong conclusion would reach everyone.
- **The hub inside the relay.** The reason (self-hosting, ADR 0016) is gone; one backend with accounts is
  simpler and can use a real database.
- **Desktop keeps its own IPC for the engine.** Every new capability would be written twice.
- **Cloud rooms in v2.0.** The agent stays on the person's computer, under their keys.
- **Shared credentials for an organization's MCP servers.** Per-person credentials first; shared ones need
  a decision on storing secrets.

## Plan

Phases are in [`docs/plans/plural-v2.md`](../plans/plural-v2.md): 0 decisions and the legal and
repository split; 1 the hub (organizations, channels, room registry); 3a the shared UI base, in parallel
with 1; 2 context engineering (and 2b the `full` storage mode); 3b the v2 layout; 4 the inbox; 5 MCP and
roles; 6 convergence (the TUI goes). The work lands in one long-lived pull request, in slices.
