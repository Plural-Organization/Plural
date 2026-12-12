# Cleanup plan for 0.4.10

A read-only audit of `src/plural`, `app`, `client`, `desktop`, `engine` and `tui`, and the order to clean them up in. No code changes here.

Line numbers are at `origin/main` `28761d28` (release 0.4.8). They will drift; search for the quoted symbol when they do.

## Summary, in order

1. **Wave 1, now:** delete what is verified dead, and drop self-hosting with its deploy files and docs (1.7). That is about 600 lines of TypeScript (3 unused `ui/` files, `tui/src/folders.ts`, about 15 exports), 5 Python symbols, 118+ i18n keys in each of 3 locales, and 2 stale root docs. Also fix the licence mismatch and scrub a personal path from `docs/plans`. Almost nothing here touches the open branches.
2. **Wave 2, before device pairing:**
   - Now, on `main`: separate the token desk, the hub-id helpers and the writers file from admission, and route "who holds the host's rights" through one question.
   - After 0.4.9 merges: take the 330 lines of admission out of `actor.py`.
3. **TUI removal, all in 0.4.10:**
   - Delete `tui/` (about 16k lines) and what only it used in `engine/` and `client/`.
   - The Python CLI becomes the only `plural`.
   - This makes several wave 3 items smaller or removes them.
4. **Wave 3, after each release merge:**
   - Split `actor.py`, `plugins.py`, `SessionView.tsx`, both `App.tsx` files and `bootstrap._assemble`.
   - Move the duplicated formatters and the diff parser into `client/`.
   - Bring `development.md` and `CONTRIBUTING.md` in line with CI.

## How to read this

- **Size** is the lines removed or moved: S under 50, M 50 to 300, L over 300.
- **Risk** is how likely the change is to break behaviour or conflict with open branches.
- **Branches** says whether an open long branch touches the same lines. "Clear" means none of them does.

### The open long branches

`integrate/sealed-rooms` (0.4.9), `feat/notification-center` and `feat/friends` are stacked. All three contain `origin/main`, and each is 23 to 27 commits ahead of it. They share the sealed-rooms commits, and the tips of sealed-rooms and notification-center differ in only 9 files. Treat them as one base plus small deltas.

Files outside `tests/` that the stack changes, and that this plan also touches:

| File | Changed on the stack |
|---|---|
| `src/plural/host/bootstrap.py` | +31/−15 (relay address, sealing) |
| `src/plural/host/actor.py` | +23: `_welcome` (≈1405) and `_on_disconnect` (≈2552), both in the admission code |
| `src/plural/host/invites.py` | +26: `link_base` becomes `RoomAddress` |
| `src/plural/host/transport/*` | sealing |
| `app/src/components/SessionView.tsx` | +28 |
| `app/src/App.tsx` | +51 (notification-center) |
| `app/src/i18n/{ru,kk,zh}.ts` | +24 to +34 each, appended keys |
| `client/src/wire.ts`, `client/src/session.ts` | sealing |
| `tui/src/{App.tsx,trays.ts,joined.ts,cli.tsx}`, `tui/src/components/Sidebar.tsx` | +34 in all, small |

These files are not touched by any branch: `host/gateway.py`, `host/hub_admission.py`, `core/roles.py`, `core/visibility.py`, `host/plugins.py`, `app/src/components/ui/*`, `app/src/lib/diff.ts`, `client/src/diff.ts`, and everything under `agent/`.

---

## Wave 1: deletions (now, before 0.4.10 feature work)

These changes are cheap and rarely conflict. Land them as one PR, or as one PR per area.

### 1.1 Python dead code

I ran vulture at 60% confidence and checked each hit with grep. Most hits are false positives: typer commands, pydantic validators, `HTMLParser` overrides, uvicorn hooks, and the public plugin API (`PluginApi.instructions/deny`, `CommandContext.notify`, the `Sessions` protocol, which `tests/e2e/test_plugins.py` uses). Those stay. These are the confirmed ones:

| Item | Size | Risk | Branches | Note |
|---|---|---|---|---|
| `src/plural/agent/providers/cli/prompt_cli.py:92` `continuation_text` | S (4) | Low | Clear | Only its own docstring at :98 refers to it. Update that docstring. |
| `src/plural/agent/subagents/__init__.py:167` `is_off` | S (2) | Low | Clear | No callers. |
| `src/plural/bridge/discord.py:224` `_Tick` | S (4) | Low | Clear | Never instantiated. |
| `src/plural/bridge/service.py:58,373` `_Live.retry_in` | S (2) | Low | Clear | Written but never read. The status at :293 does not show it. |
| `src/plural/host/connectors.py:119` `nudge` | S (3) | **Med** | Clear | **Check before deleting.** Its docstring says personal connectors follow people in and out, but nothing calls it. Either delete it, or it is a missing call in the actor's join and leave path. The owner decides; a behaviour fix does not belong in a cleanup PR. |

### 1.2 Stale comments that point at removed things

| Item | Size | Risk |
|---|---|---|
| `src/plural/host/actor.py:1361`: "A v1 team's proof (`hello.team`) is not read". `SessionHello` has no `team` field since ADR 0032. Delete the line. | S | Low |
| `origin/chore/remove-dead-code` (1 commit, 706 behind main, from 2026-11-03) | S | Low |

The `chore/remove-dead-code` branch is too stale to rebase. Close it. This wave replaces it.

### 1.3 i18n keys nobody uses

`app/src/i18n/index.ts:86` keys translations by their English text: `DICTS.en = {}`, and `ru`, `kk` and `zh` each have the same 1702 keys. **118 keys** never appear in `app/src` or `client/src`. Matching is by substring, so 118 is a lower bound. Five more keys appear only in Python or Rust strings ("Remove it", "Chat apps", "Open @BotFather", "Bot token", "Disconnect"); keep those. The largest blocks, with paths in `ru.ts` (the same lines exist in `kk.ts` and `zh.ts`):

| Block | Size | Risk |
|---|---|---|
| `ru.ts:839–895`: the old Telegram setup wizard ("Connecting to Telegram…", "Pair with your Telegram account"…), about 40 keys | M (×3 locales) | Low |
| `ru.ts:89–93`: the old relay-sharing settings ("Anywhere, through the Plural relay") | S | Low |
| Singles: :16, :41, :42, :100, :130, :190, :196, :307–308, :531, :713 ("plan mode"; the four other permission labels are live through `client/src/presenter.ts:7`), :1137, :1660–1661, :1717–1719 | S | Low |

Also fix two gaps: `app/src/state/agent.ts:64` uses a key that has no translation, and `app/src/components/setup/Onboarding.tsx:125` shows English without `t()`.

**Branches:** the stack appends keys at the ends of the locale files. Deleting whole blocks in the middle should merge cleanly, but run the merge against `integrate/sealed-rooms` before landing. Sorting the keys would fix the 1197 keys that sit on different lines in the three locales, but sorting rewrites every line. Leave it for wave 3.

### 1.4 TypeScript dead code

No workspace had `node_modules`, so knip was not run. Each export in the 534 TS/TSX files was grepped by whole word across all workspaces, and every candidate was checked twice. An export counts as used if anything imports it through `@plural/client` (`client/src/index.ts` is all `export *`).

**Whole files nothing imports**

| Item | Size | Risk | Branches |
|---|---|---|---|
| `app/src/components/ui/shared-tooltip.tsx` | M (387) | Low | Clear |
| `app/src/components/ui/collapsible.tsx` | S (44) | Low | Clear |
| `app/src/components/ui/separator.tsx` | S (20) | Low | Clear |
| `tui/src/folders.ts`: only `tui/test/folders.test.ts` imports it. Skip it if the TUI removal (below) lands first. | M (67 + test) | Low | Clear |

These three `ui/` files look like UI-kit files kept on purpose. Delete them anyway: it is easy to bring one back from git when a screen needs it.

**Exports with no reference outside their own declaration**

| Item | Size | Risk |
|---|---|---|
| `app/src/components/ui/button.tsx:105,124` `InlineButton`, `inlineButtonVariants` | S (~37) | Low |
| `app/src/components/ui/skeleton.tsx:38,48` `LoadingRegion`, `WhenLoaded` | S (12) | Low |
| `app/src/state/mission.ts:350` `missionCards` | S (3) | Low |
| `app/src/lib/joinLink.ts:101` `looksLikeLink` | S (8) | Low |
| `client/src/search.ts:35` `SEARCH_FILTERS`, `client/src/preview.ts:63` `isExternalPreview`, `client/src/protocol/index.ts:74` `EventOf` | S (5) | Low |
| `app/src/components/ui/scroll-area.tsx` `ScrollBar`, `getVirtualizedScrollFadeClassName`; `ui/kbd.tsx` `KbdGroup`; `ui/badge.tsx` `badgeVariants` | S | Low |

**Exports that only their own tests use.** Delete each export together with its test: `app/src/session/drafts.ts:34` `forgetDrafts`, `app/src/lib/joinLink.ts:111` `linkText`, `app/src/lib/roomSettings.ts:13` `BRIEFING_IDS`, `app/src/shell/accounts.ts:73` `activeMachines`, `tui/src/joined.ts:47` `forgetJoined` (the stack changes `joined.ts`). `app/src/lib/alert.ts:12` `unlockAudio` is different: check whether it was meant to be wired to a user gesture before deleting it. Keep `engine/src/daemon-start.ts:139` `forgetFailedStarts` and `client/src/sha256.ts:52` `sha256Fallback`; they are test hooks on purpose.

**About 150 exports used only inside their own file**, mostly types and constants (for example `tui/src/update.ts`, `tui/src/settingsModel.ts` `*Rows`, `client/src/reduce.ts` `TRANSCRIPT_LIMIT`). They are not dead. Removing the `export` keyword helps tooling, but it is churn, so do it only alongside other work in the same file.

### 1.5 Small fallbacks nobody needs

The code mostly passes for AI-tell checks. There are no Args/Returns blocks, no "Note:" preambles and no emoji in comments, and comments explain *why*. That house style is deliberate: comments in plain English that give the reason are not tells, and `shortcut:` comments are the debt convention. Out of 51 broad `except` clauses, 49 sit at a process, task, plugin or request boundary, or clean up and re-raise. Only these are real:

| Item | Size | Risk | Branches |
|---|---|---|---|
| `src/plural/host/control.py:140,241`: `getattr(host, "plugins", None)` on `Host.plugins`, a declared field (`bootstrap.py:137`). Use `host.plugins`. | S | Low | Clear |
| `client/src/reduce.ts:89,96,105,174`: `(state.trusted ?? [])`, but `SessionState.trusted` is a required `string[]`. | S | Low | Check (`client/` is busy on the stack) |
| `src/plural/fake_hub/assistant.py:461`: `except Exception: continue` with no log. It is a dev fake, but it hides failures in its tests. Narrow the exception or log it. | S | Low | Clear |
| `src/plural/host/handover.py:111`: `transfer.parts or []` straight after the branch that sets it. Have `_pack` return the parts instead. | S | Low | Clear |
| `src/plural/host/people_desk.py:110`: `# type: ignore[arg-type]` over a `Future[T]` versus `Future[object]` mismatch (`inbox.py:267`). Type the field to match. | S | Low | Clear |
| User actions that fail silently: `.catch(() => undefined)` at `app/src/components/canvas/BoardPane.tsx:759` (send to agent), `MembersDialog.tsx:81`, `JoinDialog.tsx:68`. Show the error instead. This is a small behaviour change, so give it its own PR. | S | Med | Clear |

Leave these as they are: the docstrings that are long next to one-line bodies (`agent/providers/cli/claude_code.py:352`, `agent/tools/base.py:28`, `host/plugins.py:855–881`) explain why the code is the way it is. Trim them only when the file is touched anyway.

### 1.6 Repository hygiene (docs only, never conflicts)

| Item | Size | Risk |
|---|---|---|
| `docs/plans/qa-audit-0.3.1.md:6` gives a personal local scratch path. Scrub it. | S | **Med** (personal info) |
| `PLAN_PLURAL_CONTEXT.md` (root, 219 lines, Russian, internal): delete it. ADR 0027 names it; change that line to say the plan was internal. | S | Low |
| `docs/REPO_OVERVIEW.md` (111 lines, Russian): describes the old TUI-only product (`plural join "ws://…"`) and duplicates README and `development.md`. Delete it. | S | Low |
| Licence mismatch: `desktop/package.json:98` says `GPL-3.0-only`, while `pyproject.toml:6` and the README say `GPL-3.0-or-later`. The other four workspace `package.json` files have no `license` field. | S | **Med** (legal) |
| Two ADRs are numbered 0018 (`0018-approvers.md`, `0018-chat-bridges.md`). Also, `feat/friends` adds `0039-friends-and-home.md`, while the device-pairing ADR is being drafted on `docs/adr-0039-host-devices`. Settle the numbers before both merge. | S | Low |

### 1.7 Self-hosting goes (decided 2026-12-12)

Plural is run by us: our relay, accounts and hub. ADR 0021 already dropped self-hosting for v2, and nobody deploys these files any more. The production relay is built by hand from `deploy/relay.Dockerfile` only. Delete the self-hosting setups and the docs for them, and keep what the relay, the sandbox and CI still use.

**Delete**

| Item | Size | Note |
|---|---|---|
| `render.yaml` | S | Render blueprint for a relay and a host. Untouched since 2026-10-27. |
| `deploy/railway/` (`host.json`, `relay.json`) | S | Railway. |
| `deploy/cloud-init.yaml` | S | A VM that builds the host image. |
| `deploy/docker-compose.yml`, `deploy/Caddyfile` | S | Relay plus Caddy for TLS. Also drop the `docker-compose` entry in `.github/dependabot.yml:43–44`. |
| `deploy/systemd/`, `deploy/launchd/` | S | Units that run `plural-host` as a service. Nothing in the code uses them; the desktop's daemon starts itself. |
| `docs/self-hosting.md` | M | "Running on a server". |
| `docs/plans/*` except `plural-v2-handoff.md` (a colleague works from it) and this plan until it is done | M | Internal plans and audits, not for a public repo. Answers "Not covered" below. |
| `docs/REPO_OVERVIEW.md` | S | Already in 1.6. |

**Keep**

| Item | Why |
|---|---|
| `deploy/relay.Dockerfile` | The production relay is built from it (by hand, on the relay box). |
| `deploy/host.Dockerfile`, `deploy/host-entrypoint.sh` | `scripts/plural-sandbox` builds the agent's sandbox from them; `security.yml:58` scans both images. |
| `docs/adr/` | Records of why. ADRs that mention self-hosting (0013, 0016, 0017, 0021, 0023, 0032, 0037) stay as written; history is not rewritten. |
| `docs/threat-model.md`, `configuration.md`, `development.md`, `protocol.md`, `usage.md`, `plugins.md`, `desktop/docs/` | `SECURITY.md`, the READMEs, `CONTRIBUTING.md` and code comments link to them. |

**Links to fix in the same PR**

| Where | Change |
|---|---|
| `docs/configuration.md:97` | Drop the "Running the relay and a host on Railway, Render…" line. |
| `docs/usage.md:28` | `--tunnel` links to `self-hosting.md`: describe it in place or drop the link. |
| `tui/src/settingsModel.ts:306` | The relay hint points at `docs/self-hosting.md`. Moot if the TUI removal lands first. |
| `docs/adr/0021-plural-v2.md:129` | Names `docs/self-hosting.md`. Leave the ADR, or add "(since removed)". |
| `docs/adr/0021-plural-v2.md:4,153`, `0022:4` | Link `docs/plans/plural-v2.md`. If it is deleted, say the plan was internal. |
| README | Check for a link to self-hosting or the deleted plans. |

**Only our relay (decided 2026-12-12).** A room goes through `wss://relay.plrl.host` or stays on this computer (`--local`). Nobody picks another relay. Remove every way a person can set one:

| Where | What goes |
|---|---|
| `src/plural/daemon/app.py:308–318` `_relay`, `:326–328` `settings` | A page can name a relay, and that one becomes the computer's relay. Drop the `relay` field from the start/resume request bodies and the settings answer. |
| `src/plural/agent_setup/store.py:138–151` `relay()` / `set_relay()` and the `relayUrl` / `share` keys in the setup file | The saved relay. Ignore the keys on read; old files keep loading. |
| `src/plural/daemon/app.py:615–616`, `src/plural/cli/remote.py:116`, `src/plural/host/control.py:211` | `store.relay() or DEFAULT_RELAY_URL` becomes `DEFAULT_RELAY_URL`. |
| `src/plural/cli/main.py:116` `--relay` (help "Relay URL") | Not a user option any more. |
| `engine/src/settings.ts:27,44,90` `relayUrl`, `engine/src/share.ts:13,67–72`, `engine/src/options.ts:39` | The TUI and engine setting. Goes with the TUI removal if that lands first. |
| `tui/src/settingsModel.ts:300–306`, `tui/src/components/SettingsDialog.tsx:232,284` | The relay field in F2. Same. |
| `docs/configuration.md:95` and any other "your own relay" text | Docs. |

**What stays:**
- the relay server itself (`src/plural/relay`, `deploy/relay.Dockerfile`, its `PLURAL_RELAY_*` server settings): it is our relay;
- `--local` rooms, which never leave the computer;
- one internal way for tests to point a host at a local relay. Today 9 test files use `relay_url=` or `PLURAL_RELAY_URL`. Keep `HostSettings.relay_url` as a field that code and tests set, but don't read it from the environment or offer it on the CLI. The daemon passes the address to its host over the internal `--relay` argument (`rooms.py:305`): hide that argument from `--help`, or move it into the warm host's JSON line.

**Links that skip the relay go too (decided 2026-12-12).** Tunnels, a public URL and sharing on the local network hand out links to the host itself, bypassing our relay:

| Where | What goes |
|---|---|
| `engine/src/tunnel.ts` (whole file), `engine/src/options.ts:8,88,212–213` `--tunnel` | Starting `cloudflared` or `ngrok` and putting its address in the links. Goes with the TUI removal if that lands first. |
| `engine/src/share.ts:21,78` | The local-network choice (`--bind 0.0.0.0 --public-url ws://<lan>:<port>`) and `--public-url` in `ADDRESS_FLAGS`. |
| `engine/src/options.ts:40` `--public-url` | The option. |
| `src/plural/cli/main.py:128,191` `--public-url`, `:295–297` the "direct" opt-out | The host's option. `--bind` stays only as far as `--local` needs it. |
| `src/plural/host/config.py:17,42,158` `public_url` and the comment, `src/plural/host/hub.py:265` | The link base becomes the relay, or the loopback address for `--local`. |
| `app/src/lib/analytics-schema.ts:33` `share: "tunnel"` | The analytics value. Keep reading old events if dashboards use it. |
| `app/src/i18n/{ru,kk,zh}.ts` "Hosting a team through a tunnel" block (ru `:907`, kk/zh `:938`) | Its keys, if 1.3 has not dropped them already. |
| `app/src/state/joined.ts:56,82` | Comments about tunnels that change address. Check that the code under them still needs to exist. |
| `docs/usage.md:26,28`, `docs/configuration.md:21` | The rows for `--relay`, `--public-url` and `--tunnel`, and "your own address" in `PLURAL_RELAY_URL`'s row. |

Not this: `validate_public_url` in `src/plural/agent/tools/extra/web.py` is the web tool's SSRF check, not a link setting.

The one test file that covers tunnels or the public URL goes or shrinks with it.

**Compatibility:** a setup file or a 0.4.9 app that names another relay is ignored, not rejected: the room starts on ours. Say so in the release notes.

**Order with the rename below:** land 1.7 before the `plural-host` → `plural` rename. Its row for self-hosting files then shrinks to `deploy/host.Dockerfile`, `host-entrypoint.sh`, `relay.Dockerfile` and `scripts/plural-sandbox`, and the warning about existing self-hosted setups breaking no longer applies.

---

## Wave 2: split the identity and admission layer (before device pairing)

**This wave is provisional.** The 0.4.10 device-pairing design (the ADR on `docs/adr-0039-host-devices`) has no commits yet. The items below are the seams I found in the code. They do not propose a design for pairing; re-read this wave once that ADR is written.

### What the code does today

- The host is one participant, `p_host`. Its token is minted once, at `src/plural/host/bootstrap.py:709` (`gateway.issue(host)`), and travels as `?token=` in `host_link` (`bootstrap.py:162,167`). Every paired device that opens a room gets that same bearer link (`daemon/remote/commands.py:65` strips only `local_link`).
- So a device cannot be told apart from another device, or from the computer. `docs/threat-model.md:31` already records the consequence: "a host token for a terminal room lasts until it expires."
- Who holds the host's rights is decided by the literal id `HOST_PARTICIPANT_ID` in about 37 places: `core/visibility.py:23–58` (10), `core/state.py:443`, `host/plugins.py:391,401,1247`, `host/handover.py:145` and `host/chat_import.py:69`. It is not decided by `Role.HOST`.
- Admission is spread over three files:
  - `host/gateway.py` (153 lines) mixes two jobs. Its token desk is `issue`, `remember`, `identify`, `_identify_before` and `_current`. Its routing is `admit`, which takes an invite, a room link or a token.
  - `host/hub_admission.py` (229 lines) mixes three jobs:
    - id helpers, `participant_id_of` and `account_of` (:39–48);
    - the writers file, JSON on disk read on every call (:120–161), which is storage inside admission;
    - pass checks and the hub question (`admit`, `ask`).
  - `host/actor.py` holds the rest, in about 330 lines (see 2.2).
- `actor.py:70` imports `participant_id_of as hub_participant_id`, so the same helper has two names.

### Items, in landing order

| # | Item | Size | Risk | Branches |
|---|---|---|---|---|
| 2.1 | Move the participant-id helpers (`participant_id_of`, `account_of`, `PARTICIPANT_PREFIX`) from `host/hub_admission.py:33–48` next to `HOST_PARTICIPANT_ID` in `protocol/models.py`, or into a small `core/ids.py`. Drop the `hub_participant_id` alias at `actor.py:70`. Callers: `actor.py` (15), `bootstrap.py`, `connectors.py`. | S | Low | Clear, except one import line in `actor.py` |
| 2.2 | Move the writers-file persistence (`hub_admission.py:120–161`) into a small store next to `storage/`, behind `writes(account)` and `let_write(account, writes)`, so `HubAdmission` only checks passes and asks the hub. Keep the atomic write and the 0600 mode. | S | Low | Clear |
| 2.3 | Split `Gateway` (`host/gateway.py`) into a token desk (`issue`, `remember`, `identify`, `_identify_before`, `_current`, `issued`) and admission routing (`admit`, `admit_approved`). The token desk is where per-device host tokens would go. Do not change behaviour. `tests/unit/test_joins.py` and `tests/integration/test_hub_join.py` cover it. | M | Med | Clear |
| 2.4 | Have one question answer "does this participant hold the host's rights", and route the `== HOST_PARTICIPANT_ID` checks in `core/visibility.py` through it. Pure refactor: the answer stays "`p_host` only" until the pairing ADR says otherwise. | M | **Med** | Clear |
| 2.5 | Take admission out of `SessionActor` into a desk, following the existing `board_desk.py` and `people_desk.py` pattern rather than a new abstraction. What moves: hub sweep and arrivals (`actor.py:688–793`), `_hello` to `_authenticate` (`:1348–1529`: hello, hold, welcome, knock, join decide and expire, link revoke), and `_ban`, `_writes`, `_remember_writer`, `_require_guest` (`:2972–2995`). About 330 lines. | L | **High** | **Conflicts**: sealed-rooms changes `_welcome` and `_on_disconnect` |
| 2.6 | Pull the admission wiring out of `bootstrap._assemble` (`bootstrap.py:387–739`, 353 lines in one function): gateway, links, `_hub_admission` (:778), and the host token. | M | Med | **Conflicts**: the stack changes `bootstrap.py` (+46) |
| 2.7 | `core/roles.py`: nothing to change. It is a flat table with a test (`tests/unit/test_roles.py`). Add a test that every `Command` type has an entry: a missing entry silently means "nobody", because `PERMISSIONS.get(..., frozenset())`. | S | Low | Clear (the stack adds no commands here) |

**Order and base.**

- 2.1–2.4 and 2.7 touch no file the long branches touch. They can land on `main` now.
- 2.5 and 2.6 must go on top of `integrate/sealed-rooms`, or wait until 0.4.9 merges. Otherwise sealed-rooms gets conflicts in `_welcome`.
- Land 2.5 and 2.6 before the pairing feature branch starts, so pairing adds a device path to a small admission desk instead of to `actor.py`.

---

## TUI removal (one step, in 0.4.10)

Agreed with the maintainers:
- The interactive terminal UI goes: the chat, panels, picker, onboarding and the rest of `tui/`. That is 118 files, about 16,200 lines of TS/TSX.
- Nobody uses it: the team runs the desktop app and the web app.
- It goes in one release, with no deprecation step first.
- Linux, WSL and headless devbox hosts still need a command line for `login`, `stop` and starting a host. The Python CLI already has those commands. It becomes the only `plural`: `plural-host` is renamed, with no alias.

### What exists today

**Two executables.** `install.sh` installs both, as frozen executables from the release:
- `plural` (`install_client`, `install.sh:314–316`) is compiled from `tui/src/cli.tsx` with Bun:
  - `release.yml:63`: `bun build src/cli.tsx --compile`, one target per platform at `:47–50`.
  - The Bun runtime is most of its size (`release.yml:72`).
- `plural-host` (`install_host_any`, `install.sh:318–327`) is the PyInstaller build of `plural.cli.main:app` (`scripts/build-host.sh`, `release.yml:96–110`). It falls back to `uv tool install plural-agent` (`install.sh:228–232`).

`install.sh` never installs Bun itself; Bun lives only inside the `plural` binary. If `plural` is no longer built, `install.sh` loses `install_client` and the `for name in plural plural-host` progress loop (`install.sh:134`), and nothing else.

**Nothing in `app/` or `desktop/` imports from `tui/`** (`@plural/tui`, `tui/src`). The few places that still mention the TUI:
- `client/src/commands.ts:13` `Surface = "tui" | "web"`, plus the TUI-only commands `/fork`, `/resume` and `/settings` (`:79,80,84`) and the `unlisted: ["tui"]` at `:51`.
- The settings file is named `tui.json`. Both `engine/src/settings.ts:62` and the Python side, `src/plural/agent_setup/store.py:20`, read it. **Keep the name**: users' saved agent choices live there. Renaming it needs a migration and is not part of this work.
- `desktop/docs/development.md:62` refers to `tui.json` for docs screenshots.

**The `engine/` workspace is shared.** `desktop/` imports three of its modules:
- `engine/src/daemon-forward.ts`, `engine/src/daemon-start.ts`, `engine/src/host-process.ts`;
- through them, also `daemon-routes`, `paths`, `private-dir` and `control`.

Only the TUI uses `agent`, `credentials`, `extras`, `options`, `presets`, `sessions`, `settings`, `share`, `theme`, `tools` and `tunnel`. They go with the TUI; check each once more against `app/` and `desktop/` in the same PR.

`engine/src/host-process.ts:22` runs `plural-host` by name unless `PLURAL_HOST_CMD` is set. `desktop/electron/services.ts` and `coalesce.ts` assume the same.

**`client/` exports that only the TUI uses:** `client/src/diff.ts` (82 lines, exported via `client/src/index.ts:9`) with `languageFor`. The app has its own `parseDiff` in `app/src/lib/diff.ts` and does not import the client one.

### What each `plural` command does today, and where it goes

`engine/src/options.ts:31` already hands most commands to `plural-host` (`PASSTHROUGH`: `relay, doctor, export, sessions, rm, login, logout, whoami, daemon, stop, bridge, remote`). So the move is smaller than it looks.

| `plural …` today | Implemented in | After the move |
|---|---|---|
| `login`, `logout`, `whoami`, `stop` | Python already: `src/plural/cli/main.py:40–60` (lazy group), `cli/account.py:28,178,189`, `cli/stop.py:129` | Unchanged |
| `relay`, `doctor`, `export`, `sessions`, `rm`, `daemon`, `bridge`, `remote` | Python already: `cli/main.py:502,626,714,738,819,850`, `cli/bridge.py`, `cli/remote.py` | Unchanged |
| `plural [prompt]`: start a host here and open the TUI | TS: `tui/src/cli.tsx:463` → `run()` | `plural host` already starts a host (`cli/main.py:107`). It needs to print the link (and open it in the browser on a desktop). The prompt argument goes, or becomes `--prompt`. |
| `plural import claude[:id]` | TS, but it only adds `--import` to the host's arguments (`engine/src/options.ts:125–131`) | `plural host --import …` (the host already takes `--import`, `cli/main.py:138`). |
| `plural update [--check]` | TS: `tui/src/update.ts` (189 lines). Asks the GitHub releases API, then downloads and runs `install.sh` (`:4–5,56`) | **Not ported for now.** The docs tell users to rerun `install.sh`. Record it in the code as `shortcut: update = rerun install.sh, port it if Linux users ask`. |
| `plural join <link>` | TS: opens the TUI in a room (`cli.tsx:458`) | Goes. Open the link in the browser. Say so in the release notes. |
| `plural -r`, `-c` (resume, continue) | TS, TUI only | Goes. The desktop and web apps list sessions. |
| `plural --version` | TS | **Add it to the Python CLI**: today it shows the version only inside the `doctor` and `host` JSON (`cli/main.py:355`), with no `--version` flag. |
| `plural --selftest` | TS, a renderer probe used by CI (`ci.yml:72–73`) | Goes with the TUI. |

### The 0.4.10 change, one release

| Item | Size | Risk |
|---|---|---|
| **Rename `plural-host` to `plural`, with no alias.** One mechanical PR in this release; every place is listed in "The rename, place by place" below. | M | **Med** (many files; the daemon upgrade below) |
| Add `plural --version` to the Python CLI. | S | Low |
| `plural host` prints the room link (and opens it in the browser on a desktop). | S | Low |
| `install.sh`: remove `install_client` (`:314–316`) and the progress loop entry at `:134`. Install the frozen Python build as `plural` only. Remove a leftover `$BIN_DIR/plural-host` (default `~/.local/bin`) from older installs, next to `retire_uv_host` (`:402`). Also update `warn_other_copies plural-host` (`:522`), the check at `:519`, the step texts at `:225,228,492` and the progress file names at `:482`. | S | Med (the installer is what everyone runs; try it on macOS and Linux) |
| Delete the `tui/` workspace (118 files, about 16.2k lines) and its entry in the root `package.json` workspaces. | L | Low (nothing imports it) |
| `ci.yml:62,63,70–73`: remove the TUI typecheck, test, build, native renderer install and `--selftest`. | S | Low |
| `release.yml`: remove the TUI version check (`:32`) and the Bun build job (`:42–72`). Align `scripts/release-downloads.sh:5`, which counts `plural` tarballs, and `.github/workflows/downloads.yml`. | M | Med (release pipeline; do a dry run) |
| Delete the `engine/` modules only the TUI used (list above, 1,209 of `engine/`'s 2,111 lines today). | M | Med |
| In `client/`: delete `src/diff.ts`, the `"tui"` surface and the TUI-only commands in `src/commands.ts`. Then run the dead-export sweep from 1.4 again. | M | Low |
| Remove the `tui` keyword in `pyproject.toml:9`. | S | Low |
| Docs: about 60 lines name `plural-host` or TUI-only commands. `docs/usage.md` (29) and `docs/self-hosting.md` (12) have the most; then `development.md` (6), `plugins.md` (5), `protocol.md` (4), `README.md`, `configuration.md` and `chat-bridge.md` (1 each). Also `desktop/docs/development.md:62` and the mention of Bun in `CONTRIBUTING.md`. `docs/REPO_OVERVIEW.md` (4) is deleted in wave 1 anyway. | M | Low |
| Release notes. The TUI is gone. `plural join` becomes opening the link in a browser. `plural -r`/`-c` become the session list in the apps. `plural update` becomes rerunning `install.sh`. `plural-host` is now `plural`: scripts, systemd units and Docker setups that call `plural-host` must change. **Anyone who installed the old Bun-built `plural` (0.4.9 or earlier) reinstalls with `install.sh`**: there is no compatibility for that binary, and nothing is published under its old download names. | S | Low |
| Keep the settings file name `tui.json` (see above). | | |

### The rename, place by place

`git grep -n "plural-host\|PLURAL_HOST_CMD"` at `28761d28` finds about 150 lines outside `docs/` and `tui/`. Rename them all in the same PR.

| Where | Lines | Note |
|---|---|---|
| `pyproject.toml:47` | `[project.scripts]` becomes only `plural = "plural.cli.main:app"` | |
| `src/plural/cli/main.py:73,282` | Typer `name` and `prog_name` | |
| `src/plural/cli/main.py:324,571`, `bridge/bridge.py:355,471`, `host/takeover.py:4`, `cli/lazy.py:3`, `agent/skills/builtin/plural-plugins/SKILL.md:244` | help texts, docstrings and the plugins skill | The skill text reaches the agent; keep it right. |
| `src/plural/cli/main.py:836` | `doctor`'s list of copies on `PATH` (`plural`, `plural-host`) | Keep `plural-host` here so `doctor` warns about a leftover copy. |
| `src/plural/cli/stop.py:15` `NAMES` | which processes `plural stop` recognizes | **Keep `plural-host` in this set.** It is how the new `plural stop --daemon` finds a 0.4.9 daemon (see below). |
| `src/plural/daemon/rooms.py:45–50` | how the daemon finds the host to start: `PLURAL_HOST_CMD`, else `plural-host` beside `sys.executable`, else on `PATH` | Must change, or the daemon starts no rooms. |
| `.github/workflows/release.yml:109–111,149–151` | `stage/plural-host/plural-host` | Becomes `stage/plural/plural`. |
| `.github/workflows/release.yml:114–116,154–156,123–126,163–166` | archive names `plural-host-<os>-<arch>.tar.{xz,gz}`, their `tar -C stage plural-host`, and the checksum globs | Become `plural-<os>-<arch>…`. These are the names the removed Bun `plural` used. A 0.4.9 `plural update` will now download the Python build under that name, which is fine: users reinstall anyway. |
| `.github/workflows/release.yml:175,185` | the desktop bundle: unpack into `desktop/host`, and `Contents/Resources/plural-host/plural-host` | Change together with `desktop/package.json:65–66` and `desktop/scripts/before-pack.cjs:7`. |
| `.github/workflows/frozen-host-smoke.yml:25–27` | the smoke test's binary path | |
| `scripts/build-host.sh:4,15,26,27` | PyInstaller `--name plural-host` and the spec file name | This sets the output path everything above relies on. |
| `scripts/release-downloads.sh:5`, `.github/workflows/downloads.yml` | counting downloads by name | Use the new archive names. Counts of `plural-*` from before 0.4.10 are the Bun client, so the series breaks. |
| `desktop/electron/main.ts:25–37` | `.venv/bin/plural-host` for a checkout, and `resources/plural-host/plural-host` in the packaged app | |
| `desktop/electron/services.ts:1,13,82`, `coalesce.ts:1` | comments and an error text | |
| `engine/src/host-process.ts:22` | the default command when `PLURAL_HOST_CMD` is unset | Keep the `PLURAL_HOST_CMD` variable name: users and docs set it, and it names the host role, not the program. |
| `engine/src/daemon-start.ts:244`, `engine/src/sessions.ts:48`, `engine/package.json:6`, `engine/test/daemon-start.test.ts:8,115` | comments, an error text and tests | `sessions.ts` may go with the TUI anyway. |
| `app/src/components/setup/Onboarding.tsx:96,196` | texts shown to the user | Not translated today, so there are no i18n keys to change. |
| `client/src/takeover.ts:3` and `client/src/takeover.test.ts:6–7`; `app/tests/takeover.test.tsx:9,51,56` | the takeover command the app tells people to run | |
| `app/src/lib/bridge.ts:35` `TO_FRAME = "plural-host"` | **not a program name**: the tag on `postMessage` between the app and its preview frame | Both ends come from this one constant (`app/src/components/canvas/frameShare.tsx:46` sends it, and the script injected at `bridge.ts:91` checks it), so a rename stays consistent. It does not have to change; rename it only for clarity. |
| `client/test/support/host.ts:83,169`; `tests/integration/test_{handover_process,host_control,host_process,hub_host}.py`; `tests/integration/test_install_script.py:49–50,190,292,297,344`; `tests/unit/test_{stop,copies_and_daemon_version,daemon_lock}.py` | tests that start or expect `plural-host` | `test_stop.py` should keep one case for a `plural-host daemon` process line (see `NAMES` above). |
| `deploy/host.Dockerfile:18–22`, `deploy/host-entrypoint.sh:24`, `deploy/relay.Dockerfile:16`, `deploy/cloud-init.yaml:14–15`, `deploy/systemd/plural-host.service:8`, `deploy/launchd/dev.plural.host.plist:11`, `render.yaml:10`, `scripts/plural-sandbox:14,19,64` | self-hosting files | **Existing self-hosted setups break** when they pull 0.4.10: the systemd unit and relay image call `plural-host`. Put this in the release notes. The Docker image and service names (`plural-host`) can stay; only the command inside changes. |
| `desktop/README.md:26,127–166`, `desktop/docs/{architecture,development,features,security}.md` | desktop docs | |
| `README.md`, `docs/*.md` (about 60 lines, see the docs row above) | user docs | |

### A 0.4.9 daemon during the upgrade

The daemon a 0.4.9 desktop app or terminal started runs as `plural-host daemon`. After the upgrade, the new app has to stop it before it starts `plural daemon`, so two daemons never compete for `~/.plural/daemon.sock`.

The code already does this:
1. `engine/src/daemon-start.ts:224–242` asks the socket (or the old port) for the running daemon's version.
2. If that version is older than the engine the app carries, it runs `<new engine> stop --daemon` (`stopDaemons`, `:245`).
3. It waits up to 15 s for the socket to go quiet.

`stop --daemon` finds processes by name through `src/plural/cli/stop.py:15` `NAMES`. **So the upgrade works only while `NAMES` still contains `plural-host`.** Keep it there for at least this release, and keep the test case in `tests/unit/test_stop.py:16,27`.

A daemon the person started by hand from a terminal is stopped the same way, as long as it answers on the socket.

**Risk: Med.** Test it on macOS:
1. Run 0.4.9 with a room open.
2. Install 0.4.10 over it.
3. Check that one daemon is left (`pgrep -fl "daemon"`), that it is the new `plural daemon`, and that the room list loads.


**Before deleting**, ask the teammates who commit to `tui/`. Since 2026-11-01 (`git log --since=2026-11-01 --format=%an -- tui`): Tamirlan Kustanaev 34, Ilya Kuleshov 16 (13 + 3 under a second name), suttegi 8. Also check whether any open branch still changes `tui/`; the 0.4.9 stack touches five TUI files (+34 lines).

### What this changes in wave 3

- **3.1:** the `tui/src/App.tsx` row goes.
- **3.2:**
  - The pairs that involve the TUI go: `tokens()`/`shortTokens`, `truncate`, the elapsed-time formatter in `tui/`, highlighting, the command wrappers, and the connection groups in `tui/src/settingsModel.ts`.
  - **The high-risk diff-parser merge goes too.** Once the TUI is gone, `client/src/diff.ts` has no user and is deleted; the app keeps `app/src/lib/diff.ts`.
  - What is left is duplication inside `app/` and `client/`: the two token formatters in client, `compactDuration` versus `DetailsPanel`, the two `ago` in app, the byte sizes, the tool kinds and verbs, and the two `GROUPS` in app.
- **3.3:** the TUI i18n gap goes, and so does Bun in the contributor setup.

---

## Wave 3: everything else (right after each release merge)

Schedule each item for the day after a release branch merges, when the long branches have just rebased. One file per PR; moves only, with no behaviour change in the same PR.

### 3.1 Oversized files

Generated files are excluded: `client/src/protocol/{hub,events,commands}.ts` come from json2ts, and the i18n locales are data.

| File | Lines | Proposed split | Risk | Branches |
|---|---|---|---|---|
| `src/plural/host/actor.py` | 3092 | After wave 2.5 (−330), move these out of the actor, again on the desk pattern: (a) the 410-line `match` in `_dispatch` (:938–1347) becomes a table from command type to handler, the way `daemon/remote/commands.py` already does it. (b) The handover steps (:1745–1833) join `host/handover.py`. (c) Board, preview, cursor and typing (:1599–1725) join `board_desk.py`. (d) Skills, MCP, agents and plugin commands (:1868–2183, about 315 lines) become an extras desk. (e) Peer and hub questions and delegation (:2601–2797) join `people_desk.py`. (f) Briefing (:2922–2971) joins `host/briefing.py`. What stays is runs, emit and the loop, about 1,200 lines. | High | Stack +23 |
| `src/plural/host/plugins.py` | 1527 | (a) The public context and info types (:138–585: `CommandContext`, `HookContext`, `*Info`, `Verdict`…) become `host/plugin_api.py`. (b) `PluginTool` and `OverrideTool` (:586–770) become `host/plugin_tools.py`. (c) `PluginApi` and `PluginHost` (:776–1483) stay. Plugins receive the `plural` object rather than importing modules (`docs/plugins.md`), so moving internal modules breaks no plugin. 9 internal importers. | Med | Clear |
| `app/src/components/SessionView.tsx` | 1278 | `Connected` (:133) is one component of about 1,100 lines, with 645 lines of hooks before its render at :778. Pull these into hooks: `useCanvasDocs` (:175–251), `useTaskRuns` (:298–353), `useBranchVersions` (:414–515), `useEditing` (:516–560), and the reach/restart state (:140–168, :252–266). Then split the render into panes. | Med | Stack +28 |
| `app/src/App.tsx` | 1582 | Hooks: `useRooms` (sessions, lineage, versions, projects, :118–410), `useFolderPast` (:411–444), `useOrgShell` (org, chat, inbox, context, :445–520). The five `return (` blocks (:82, :834, :1418, :1538, :1571) are separate screens and can become separate components. | Med | notification-center +51 |
| ~~`tui/src/App.tsx`~~ | 1806 | **Dropped: the TUI is removed (see above).** Before that, about 50 `useState` calls (:155–204+) before the render at :1635. Pull out hooks for settings, feed, dialogs and tray, and the keyboard handling. Coordinate with 3.2: the feed and settings models may move to `client/`. | — | Stack +9 |
| `src/plural/host/bootstrap.py` | 810 | `_assemble` (:387–739). Wave 2.6 takes the admission part; split the rest by subsystem (tools, plugins, relay). | Med | Stack +46 |
| `src/plural/fake_hub/{app,assistant,chat,connectors}.py` | 1089 / 877 / 782 / 620 | A dev fake, so it is low priority. Leave it unless it gets in the way. | Low | Clear |

### 3.2 Duplication across app, client and tui

After the TUI removal, only the rows without a `tui/` path still apply, and the diff-parser row becomes "delete `client/src/diff.ts`".

The big pieces are already shared. Events are folded once in `client/` (`reduce.ts`, the projection), and slash commands and model catalogs live in `client/src/commands.ts` and `engine/src/presets.ts`. What is left are helpers, and `client/` owns each of them:

| Pair | Size | Risk |
|---|---|---|
| Token counts: `tui/src/trays.ts:138` `tokens()` is the same as `client/src/presenter.ts:72` `shortTokens`, and `client/src/trace.ts:91` `compactTokens` is a third version with different rounding. Keep one in `client/`. | S | Low |
| `tui/src/lib/wrap.ts:1` `truncate` is the same as the private `truncate` at `client/src/tools.ts:127`. Export the client one. | S | Low |
| Durations: `app/src/components/details/DetailsPanel.tsx:589–600` matches `client/src/trace.ts:102` `compactDuration`. The elapsed time `Ns` / `Xm Ys` is formatted three times (`tui/src/verbs.ts:30`, `app/src/components/chat/Activity.tsx:18`, `tui/src/components/Spinner.tsx:15`). Move the formatter to client; the ticking hooks stay in each UI. | S | Low |
| Byte sizes, formatted three times with base 1024 or 1000: `app/src/state/attachments.ts:161`, `client/src/attach.ts:92` `fileSize`, `engine/src/sessions.ts:19`. | S | Low |
| "Time ago", formatted three times: `app/src/platform.ts:365`, `app/src/components/hub/ChannelBlock.tsx:58` (both are named `ago`), `engine/src/sessions.ts:111`. At least merge the two app copies; the labels differ. | S | Med |
| File extension to highlight language: `app/src/lib/highlight.ts:41` vs `client/src/diff.ts:71`. | S | Low |
| Tool kinds: `app/src/lib/work.ts:11` (regex) vs `client/src/tools.ts:35` `kindOf` (a map), with different sets of kinds. Tool verb tables: `app/src/state/mission.ts:282` duplicates `app/src/components/chat/work.ts:16`. | S | Med |
| Connection groups and labels (oauth, api_key, local) are defined three times: `tui/src/settingsModel.ts:233,475–493`, `app/src/components/chat/ModelPicker.tsx:15`, `app/src/components/setup/AgentPicker.tsx:16`. Move them next to `connection` in `engine/src/presets.ts`. | S | Low |
| **Diff parsing**: `app/src/lib/diff.ts:34` `parseDiff` (326-line file, with hunks, path and counts) vs `client/src/diff.ts:12` `parseDiff` (82 lines, used by tui). The line shapes differ (`old`/`new` vs `oldNo`/`newNo`). Word highlighting also differs: `app/src/lib/diff.ts:200–255` uses a word-level LCS, `tui/src/lib/wordDiff.ts:21` a prefix and suffix. Move the app version, which does more, into client and port tui to it. `ChangesPane` depends on its shape, so this is not a drop-in change. | M | **High** |
| `app/src/lib/highlight.ts` (75) vs `tui/src/lib/highlight.ts` (145): the highlight.js tokenizer could be shared; the colours stay in each UI. | M | Med |
| `app/src/lib/commands.ts:19–34` vs `tui/src/commands.ts:20–78`: thin wrappers that differ only by `"web"` / `"tui"`. `helpText(surface, keys)` can move to client. | S | Low |

Leave alone: the joined-rooms stores (`app/src/state/joined.ts` and `tui/src/joined.ts`) and the prompt-history stores. Only their storage differs, and their logic is already in client.

### 3.3 Open-source gaps

| Item | Size | Risk |
|---|---|---|
| `docs/development.md:14` claims to list "the same checks CI runs", but `ci.yml` also runs `gen_remote_vectors.py --check` and `gen_room_vectors.py --check` (:31–32), coverage, three `benchmarks.* --check`, `pip-audit`, the TUI build and `--selftest`. Copy the real list. The protocol-change recipe at `CONTRIBUTING.md:7` also skips the remote and room vector scripts, so contributors' PRs will fail CI. | S | Med |
| `CONTRIBUTING.md` (9 lines): add a first-run setup (Python ≥3.12, uv, Node ≥22; Bun comes from npm through `tui/package.json:28`), the PR flow, and where to find good first issues. Pin versions with `.python-version` and `.nvmrc`. | S | Low |
| Add the missing standard files: issue and PR templates, CODEOWNERS, CODE_OF_CONDUCT, `.editorconfig`. | S | Low |
| `SECURITY.md` (5 lines): add supported versions. | S | Low |
| Environment variables missing from `docs/configuration.md`. The most important is `PLURAL_NO_ANALYTICS` (`desktop/electron/analytics.ts:229`); the README's analytics section (:79) does not say how to opt out. Also missing: `PLURAL_CHAT_MODE`, `PLURAL_DISCONNECT_GRACE_S`, `PLURAL_RELAY_ON_REQUEST` (`host/config.py:37,92,44`), `PLURAL_TELEGRAM_TOKEN` and `PLURAL_DISCORD_TOKEN` (`cli/bridge.py:266,289`), `PLURAL_DAEMON_*`, `PLURAL_NO_WARM_HOST`, and the `install.sh` variables. There is no feature-flag system and no dead toggle; every preference default is read. | S | Med (privacy for the analytics one) |
| CI: no workflow sets `timeout-minutes`. The `client` job also runs `uv sync` and the Python codegen, so rename it. `frozen-host-smoke.yml`, `release-retry.yml` and `downloads.yml` each need a one-line comment on what they do. | S | Low |
| SPDX licence headers: no source file has one. Optional under GPL. If wanted, add them in one mechanical PR right after a release; it touches every file. | M | Low (conflicts with everything) |
| `README.md:34`: "our hub does not serve them yet" will go stale. Track it with the hub work. | S | Low |
| Sort the i18n locale keys so diffs between locales line up. This rewrites whole files, so do it right after a release merge. | M | Low |

---

## Not covered

- The 310 `isinstance` calls and 54 `if not x: return` guards in Python were counted but not checked one by one against their callers.
- The CLI flags in `docs/usage.md` and `docs/self-hosting.md` were not checked against the real CLI.
- ~~Whether `docs/plans/*` should stay public at all is the maintainers' call.~~ Decided: they go, see 1.7.
