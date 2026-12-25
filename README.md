<div align="center">

<img src="docs/assets/logo.png" alt="plural" width="96" height="96">

# plural

**a workspace where your team and its agents work together.**

[web app](https://plrl.host/app) · [install](#install) · [quick start](#quick-start) · [docs](https://plrl.host/docs) · [security](SECURITY.md) · [contributing](CONTRIBUTING.md)

[![License](https://img.shields.io/badge/license-GPL--3.0--or--later-666666?labelColor=333333)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Plural-Organization/Plural?label=release&labelColor=333333&color=666666)](https://github.com/Plural-Organization/Plural/releases/latest)
[![PyPI](https://img.shields.io/pypi/v/plural-agent?label=pypi&labelColor=333333&color=666666)](https://pypi.org/project/plural-agent/)
[![Python](https://img.shields.io/badge/python-3.12%2B-666666?labelColor=333333)](https://www.python.org/downloads/)

<img src="docs/assets/app.jpg" alt="Bek's inbox in Plural: his session waits for his approval, and from Alia came a handoff of checkout v2, a review and a task. Nothing runs until he starts it." width="900">

</div>

---

Plural Workspaces is for engineering teams where everyone already works with a coding agent such as Claude Code or Codex. It gives them shared context, task handoff between agents and live rooms in channels, while each agent stays on its owner's computer with its owner's login.

- **task handoff** — a teammate lends their agent to your room. your agent gives it a task, it runs on their computer with their model, and the report comes back. they can turn it down. you can also hand over the whole room, conversation included, to a teammate's computer.
- **rooms** — a live session with an agent. everyone sees each reply, tool call and diff as it happens, and who is doing what.
- **organizations and channels** — a channel for each area of work. share a room to it and members join in one click; a private room is entered on the owner's yes.
- **chat** — channel chat with topics, files and voice messages, and direct messages.
- **context** — pages for the organization and each channel. pinned pages reach every agent; the rest they search.
- **connectors and team skills** — MCP servers reached through the hub, so no key lands on a room's computer, and skills every room of a channel follows.
- **you approve what matters** — write and exec actions wait for the host, and a run started by a guest is never waved through by a rule.
- **your model, your login** — Claude Code, Codex, other coding CLIs, an API key, any OpenAI-compatible endpoint, or a local model.
- **event-sourced** — an append-only log is the source of truth. reconnect, replay and audit come for free.

Team skills are in the app, but our hub does not serve them yet.

## install

**mac.** the app carries its own engine, so it needs nothing else:

```bash
curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh -s -- --app
```

it downloads the latest `Plural-Code-<arch>.dmg`, checks its checksum and copies `Plural.app` to `/Applications` (or `~/Applications`). the app is not notarized yet, and a file saved by `curl` has no quarantine mark, so macos does not stop it the way it stops one downloaded in a browser.

**windows and linux.** the desktop app is on the [releases page](https://github.com/Plural-Organization/Plural/releases/latest): an installer for windows, a `.deb` and an AppImage for linux. see [download](desktop/README.md#download) for what each needs.

**command line and web app.** on macos, linux or wsl, install the engine and work in the [web app](https://plrl.host/app):

```bash
curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh
```

## quick start

1. open the desktop app, or [plrl.host/app](https://plrl.host/app) after linking your computer with `plural login`.
2. start a room in a project folder, with the agent you choose.
3. share it to a channel of your organization, or send its link. you let in whoever comes by link.

a guest needs nothing installed: the room link opens in a browser. details on providers and keys are in [configuration](docs/configuration.md).

## how it fits together

| part | where | what it does |
| --- | --- | --- |
| host | `src/plural/` | runs the agent on your computer and decides what it may do and what leaves the machine |
| apps | `app/`, `desktop/` | one UI for the browser and the desktop |
| client and protocol | `client/`, `src/plural/protocol/` | the typed wire contract and the shared logic |
| hub and relay | our service | organizations, channels, chat and context; the relay carries room traffic and stores none of it |

the host, the apps and the protocol are open, so what leaves your computer can be checked in code. [`src/plural/fake_hub`](src/plural/fake_hub) stands in for the hub when you develop.

## docs

user docs are at **[plrl.host/docs](https://plrl.host/docs)**.

for contributors, in this repo: [development](docs/development.md) · [wire protocol](docs/protocol.md) · [threat model](docs/threat-model.md) · [design decisions](docs/adr/) · [Plural v2](docs/adr/0021-plural-v2.md)

## analytics

The web app on plrl.host asks first. If you agree, it counts a fixed list of actions with PostHog (EU), such as opening the app (with the landing link's `utm_` tags), sending a message, joining a room, taking a task or opening a tab, and how long the agent worked and whether something failed, under your account id when you are signed in and a random id of the browser when you are not. No cookies, no screen recording, and never message text, file names, commands, names, room ids or links. The list is in [`app/src/lib/analytics-schema.ts`](app/src/lib/analytics-schema.ts). Nothing is sent before you agree, when the browser asks not to be tracked, or from a copy served at any other address. The desktop app asks the same way; the host sends nothing. A problem you report yourself is separate: the dialog shows all of it, and it goes only when you press Send. Download totals of the command line and the desktop app come from GitHub releases once a day.

## acknowledgements

plural learns from [pi](https://github.com/badlogic/pi-mono), [opencode](https://github.com/sst/opencode), [hermes](https://github.com/NousResearch/hermes-agent) and [herdr](https://github.com/herdrdev/herdr). parts of the app's UI are adapted from [T3 Code](https://github.com/pingdotgg/t3code) (MIT, see [notices](app/THIRD_PARTY_NOTICES.md)).

## license

plural is free software, licensed under the [GNU General Public License, version 3 or (at your option) any later version](LICENSE). Versions up to and including 0.2.16 were released under the Apache License 2.0 and stay available under it.
