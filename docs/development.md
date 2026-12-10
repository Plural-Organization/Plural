# Development

The host is Python 3.12+ managed with [uv](https://docs.astral.sh/uv/). The client is TypeScript on Node 22+ and Bun, in npm workspaces.

## Set up

```bash
uv sync
npm install
```

## Check everything

The same checks CI runs:

```bash
uv run ruff check . && uv run ruff format --check . && uv run pyright && uv run lint-imports
uv run python scripts/gen_schema.py --check && uv run python scripts/gen_fixtures.py --check
uv run python scripts/gen_signing_vectors.py --check
uv run pytest

npm run typecheck --workspace client && npm test --workspace client
npm run typecheck --workspace engine && npm test --workspace engine
npm run typecheck --workspace tui && npm test --workspace tui
npm run typecheck --workspace app && npm test --workspace app && npm run build --workspace app
npm run typecheck --workspace desktop && npm test --workspace desktop && npm run build --workspace desktop
```

## Run from source

```bash
export PLURAL_HOST_CMD="uv run plural-host"
npm run dev --workspace tui -- --workspace ~/some-project
```

`npm run demo --workspace tui` shows a busy session without a host, which is handy when working on the interface. `npm run build --workspace tui` compiles the client into `dist-bin/plural`.

`npm run dev --workspace app` serves the browser app on http://localhost:5733. Join it with the invite or the host link of a running host. `npm run build --workspace app` writes a static site to `app/dist`, which works from the root of an address or under a path: `VITE_ACCOUNTS_URL` names the accounts service it signs in to, `VITE_DAEMON_URL` another address of the daemon, and `VITE_REMOTE=true` turns on controlling a computer from elsewhere. The hosted one is built by Vercel with the project's root directory set to `app` (`app/vercel.json`). Its Vercel project must set `VITE_ACCOUNTS_URL=https://accounts.plrl.host` and `VITE_REMOTE=true` for production and preview: they are read when the site is built, and without them the page has no sign-in, no organizations and cannot link a computer.

## Organizations on this computer

The hub's production service is private, so organizations, channels and shared rooms are tried against the fake hub. It listens on loopback, proves nothing and keeps everything in memory. Use throwaway data directories: it refuses one that is signed in anywhere else.

A shared room's address has to look like one others can reach, so the relay is named `relay.localtest.me`, a public name that resolves to this computer (or put any name with a dot in `/etc/hosts`). Each line below is its own terminal; `a` is the owner's computer and `b` a colleague's:

```bash
mkdir -m 700 /tmp/plural-a /tmp/plural-b
```

```bash
uv run python -m plural.fake_hub --link a_dev=/tmp/plural-a --link a_mem=/tmp/plural-b --relay ws://relay.localtest.me:8797 --origin http://localhost:5733
```

```bash
uv run plural-host relay --bind 127.0.0.1 --port 8797
```

```bash
PLURAL_DATA_DIR=/tmp/plural-a PLURAL_RELAY_URL=ws://relay.localtest.me:8797 PLURAL_MCP_URL=http://127.0.0.1:9 PLURAL_PROVIDER=fake uv run plural-host daemon --port 47989 --origin http://localhost:5733
```

The colleague's daemon is the same line with `/tmp/plural-b` and another port. For two people in two browsers, serve the app twice and give the second page its own account: `--origin http://localhost:5734=a_mem`. An app reaches a daemon by its data directory (the desktop app, `PLURAL_DATA_DIR`) or, in a browser, by `VITE_DAEMON_URL=http://127.0.0.1:47989 VITE_ACCOUNTS_URL=http://127.0.0.1:8790`.

## What a session cost

The host started by the terminal client logs JSON lines to `~/.plural/logs/host.log`, each with the `room`, and with the `run_id` while a run is going. Three kinds of line say where tokens and time went:

- `llm.call`: one per model call, with its `purpose` (`turn`, `compact`, `briefing`, `ask`), the tokens billed (`input`, `cache_read`, `cache_write`, `output`), `hit`, the share of the prompt read from the provider's cache, and `first_ms` and `total_ms`. A sub-agent's lines also carry `agent` and `agent_model`.
- `tool.call`: the tool, whether it was allowed, how long the approval (`wait_ms`) and the call (`run_ms`) took, the size of its result and whether it was truncated.
- `context.compacted`: why the conversation was summarized, and its size before and after.

```bash
jq -c 'select(.event == "llm.call") | {purpose, input, cache_read, cache_write, hit}' ~/.plural/logs/host.log
```

A `hit` that stays low after the first turn means something changes the start of each request. With `PLURAL_DUMP_REQUESTS=1` every request is saved, and `scripts/prefix_diff.py` names where each one stops repeating the one before it:

```bash
uv run python scripts/prefix_diff.py ~/.plural/logs/requests/<room>
```

## Layout

```text
src/plural/
├── protocol/   wire models, envelope, codec          (pure)
├── core/       state reducer, roles, policy engine   (pure)
├── security/   tokens, host keys, redaction
├── agent/      loop, tools, sandbox, providers
│   ├── loop/       the agent loop, its events, messages, approval gate and interrupts
│   ├── context/    the system prompt, compaction, briefings, per-call telemetry
│   ├── prompts/    the agent's prompts as Markdown, their parts in XML tags
│   ├── subagents/  sub-agent definitions; builtin/ holds explore, in the user format
│   ├── skills/     skill discovery and install; builtin/ holds plural-plugins
│   ├── providers/  api/anthropic, api/openai_compat with their presets.py; cli/: one module per agent CLI
│   └── tools/  core/ declared on every request, extra/ loaded with tool_search
├── storage/    SQLite event store, migrations, export
├── host/       session actor, gateway, transports
├── relay/      relay router
├── client/     connection and projection, used by tests
└── cli/        plural-host entry point
client/         @plural/client, the TypeScript protocol client. `client/src/commands.ts` lists every slash command once, for both clients: add a command there, and for a `local` one TypeScript then asks each client that has it for a handler
engine/         @plural/engine, what a client on a computer needs to start and talk to plural-host: the host process, the agent and provider catalog, credentials, saved sessions, settings, the tunnel and team hosting. Imported as `@plural/engine/<module>` by the terminal client and the desktop app
app/            the shared UI (React): the web app and the pages the desktop app runs
desktop/        the desktop app's Electron shell: `npm run dev --workspace desktop`; it starts the repository's `.venv/bin/plural-host` while developing
tui/            the terminal client
```

Layers are enforced with `import-linter`: `core` and `protocol` do no I/O, `agent` knows nothing about transports or storage, `relay` knows nothing about sessions, policy or content.

## The protocol

The JSON schemas in `client/src/protocol/` and the TypeScript types are generated from the Python models:

```bash
uv run python scripts/gen_schema.py
npm run gen --workspace client
uv run python scripts/gen_fixtures.py
```

The fixtures are produced by the Python reducer and replayed by the TypeScript tests, so the two implementations cannot drift apart unnoticed. See [`protocol.md`](protocol.md).

Signatures are checked the same way. `scripts/gen_signing_vectors.py` writes `client/test/fixtures/signing-vectors.json`: signed hub requests and joins with a room pass, with their ed25519 signatures from a fixed key, all made by the Python code. The Python and TypeScript tests reproduce those values exactly, so a change to what is signed fails both until it is made in both.

## Provider catalog

The providers the settings screen offers (NVIDIA, Groq, DeepSeek, Ollama and the rest) are defined once, in
`presets.py` next to the adapter that serves them (`providers/api/openai_compat/presets.py` holds NVIDIA,
Groq, DeepSeek and the other OpenAI-compatible ones), and `providers/catalog.py` puts them together. The host expands a preset into its adapter,
endpoint and default model. The terminal client keeps no copy: it asks the host it started for the
catalog over the control channel (`{"type": "catalog"}`) before it restores the saved model choice.

## Releasing

A tag `vX.Y.Z` that matches `__version__` and the version of the client builds the Python package and the binaries for macOS and Linux, and publishes them after the maintainer approves the `pypi` environment.

Design decisions are recorded in [`adr/`](adr/).
