# Architecture

Plural Code is a thin desktop shell around Plural's engine. The engine (`plural-host`, Python) runs the agent, the tools, approvals and the room protocol. The app starts engine processes, connects to rooms over WebSocket with Plural's TypeScript client, and draws them.

## Processes

```mermaid
flowchart LR
  subgraph App["Plural Code (Electron)"]
    R["Renderer<br/>React page (src/)"]
    P["Preload<br/>window.plural bridge"]
    M["Main process<br/>electron/*.ts"]
    R -- "ipcRenderer.invoke" --> P --> M
  end
  M -- "spawns one per hosted session" --> H1["plural-host host<br/>project folder A"]
  M -- "spawns" --> H2["plural-host host<br/>project folder B"]
  M -- "spawns commands" --> C["plural-host whoami / login /<br/>agent / team / rm"]
  M -- "spawns" --> T["plural-host bridge telegram"]
  M -- "speech helper" --> S["plural-speech (Swift)"]
  R -- "WebSocket, @plural/client" --> H1
  R -- "WebSocket, @plural/client" --> H2
  H1 <-- "relay tunnel (shared sessions)" --> Relay[("Plural relay")]
  R -- "WebSocket (joined sessions)" --> Relay
  Relay <--> Other["Someone else's plural-host"]
```

### Main process (`electron/`)

| File | Job |
| --- | --- |
| `main.ts` | The window, the app menu, IPC handlers, the global quick-prompt shortcut, permission and navigation rules, startup and shutdown |
| `hosts.ts` | The sessions this app hosts: starts `plural-host host` in a folder, configures its agent, stops it |
| `services.ts` | One-shot engine commands: `whoami`, `login`, `logout`, `agent …`, `team …` |
| `git.ts` | Git for the Changes tab, limited to a hosted session's folder |
| `voice.ts` | Speech to text: the macOS helper first, Whisper (OpenAI or Groq) as a fallback |
| `tray.ts` | The menu bar icon: a count of what waits, with approvals answerable from its menu |
| `telegram.ts` | Runs `plural-host bridge telegram --json` and keeps its bot token encrypted |
| `preload.ts` | The `window.plural` bridge, the only way the page reaches the computer |

The main process and the preload are bundled by esbuild into `dist-electron/main.cjs` and `dist-electron/preload.cjs` (`scripts/build-electron.mjs`). On a Mac with `swiftc`, the same script compiles `native/speech.swift` into `dist-electron/plural-speech`, which the packaged app carries as an extra resource.

### Preload (`electron/preload.ts`)

The window runs with `contextIsolation`, `sandbox` and no Node integration. The preload exposes one object, `window.plural`, whose methods each map to one IPC channel (`plural:start`, `plural:git-diff`, `plural:telegram-connect` and so on). The page's typed view of it is `src/platform.ts`.

### Renderer (`src/`)

A React 19 page built by Vite, styled with Tailwind CSS v4 and HeroUI v3, with UI primitives in `src/components/ui` adapted from T3 Code.

| Folder | What is there |
| --- | --- |
| `src/App.tsx` | The shell: sidebar, welcome screen, the mounted sessions, mission control, settings, dialogs |
| `src/components/` | Views. `SessionView` is one session; `details/` is the side panel (people, changes, skills, plugins, MCP, crew, rules, usage, trace); `canvas/` is the preview and the board; `chat/` is the timeline and composer; `setup/` is onboarding and settings |
| `src/session/` | Hooks for one session: the connection (`useSession`), sending prompts (`useSubmit`), attachments, voice, lending an agent |
| `src/state/` | App-wide stores (below) |
| `src/lib/` | Pure helpers: branches, board drawing, pricing, join links, connectors, commands |
| `src/i18n/` | Languages |

## How sessions run

### Hosted sessions

Opening a folder calls `window.plural.start(folder, resume, share)`. In the main process, `Hosts.start`:

1. Picks a free port and builds the launch arguments the terminal client uses (`--workspace`, `--name`, `--room` to resume, and relay or `--local` sharing from `share.ts`).
2. Starts `plural-host host` and waits for its host link and guest link.
3. Reads the provider catalog and configures the agent from the same settings and keys the terminal client saved in `~/.plural` (`tui.json`, `credentials.json`), so both clients use the same model.

Each hosted session is its own `plural-host` process. The relay lets one computer open five rooms at once, so the app keeps at most four (`MAX_HOSTED`) and leaves one for the terminal client. Starting a fifth stops the one looked at least recently (`touch` records what is on screen). Quitting the app, or a `SIGINT`/`SIGTERM` to it, stops every host it started.

The page then connects to the host link with `SessionClient` from `@plural/client`, the same client the web and terminal apps use. Sessions opened in the window stay mounted and connected, so switching between them is instant.

### Joined sessions

A link someone else sent (a `wss://` room address, a `plrl.host/?join=` link, or a `plural join …` line, all parsed by `src/lib/joinLink.ts`) is opened directly from the page. No local process runs; the WebSocket goes to the relay, which forwards to the host's computer. `src/state/joined.ts` remembers joined rooms, and `src/lib/saved.ts` keeps the pass the host hands back on welcome so a rejoin is the same person again.

### Lending an agent

A guest can lend their own agent to a room. When the room's agent hands it a task, the app starts a local, unshared session in a folder the guest picked, runs the task there, streams its steps back to the room as progress lines and returns the last answer as the report (`src/session/lend.ts`).

## The protocol client (`@plural/client`)

`@plural/client` (`client/` at the repository root) is Plural's TypeScript client, shared with the terminal and web clients. It has:

- the protocol types and JSON schemas for commands and events;
- `SessionClient`, the WebSocket connection with reconnects;
- `Projection`, the reducer that turns the event stream into session state (participants, approvals, questions, run, queue, board, preview, policy, usage);
- the feed and presenter helpers (`label`, `PERMISSION_LABELS`, mentions, commands, the context meter).

`@plural/engine` (`engine/` at the repository root) holds what the main process needs to start and configure `plural-host` (`host-process.ts`, `agent.ts`, `presets.ts`, `settings.ts`, `credentials.ts`, `sessions.ts`, `share.ts`, the tunnel and team hosting and others). The terminal client uses it too; the main process imports `@plural/engine/<module>`.

Both are workspaces of the repository, TypeScript sources bundled into the app; they are not published packages.

## State stores

Small external stores read with `useSyncExternalStore`, each kept in the window's `localStorage` where it persists:

| Store | Holds |
| --- | --- |
| `state/setup.ts` | The engine, the account and the provider catalog, read once and refreshed on ask |
| `state/preferences.ts` | Notifications, sidebar, confirmations, send key, hold to talk, crew strip, agent steps, default chat mode |
| `state/appearance.ts` | Light or dark, accent, wallpaper, dim and halftone |
| `state/joined.ts` | Sessions joined on other computers |
| `state/profile.ts` | The person's orb or photo |
| `state/share.ts` | Whether new sessions go through the relay or stay on this computer |
| `state/mission.ts` | Live cards for every session (below) |
| `lib/branches.ts` | Which session was branched from which, and a prompt to resend in a retry branch |
| `lib/pricing.ts` | Each room's budget |

Per-session state (the projection, the feed, the connection) lives in the `useSession` store for that session.

## Mission control watchers

`src/state/mission.ts` keeps a card for every session the app hosts or joined: its status (approval, question, running, idle, offline), what the agent does now, who is there, how full the context is, and what waits for this person.

- A session open in the window already has a connection, so mission control borrows its store.
- Any other session gets one light watcher: a `SessionClient` and a `Projection`, nothing else.
- `src/state/missionBridge.ts` tells the store which sessions exist; watchers start and stop to match. A refused watcher retries with a doubling delay.
- A joined room is watched only when this computer holds a pass from an earlier welcome, because an invite may work only once.

The same cards feed three places: mission control, the quick prompt, and the menu bar icon. The page sends the tray its waiting items already translated (`plural:tray`), and tray actions come back through the page, which knows the session.

## i18n

`src/i18n/index.ts` keeps the current language and a `t(text, values)` function. English text is the key; `ru.ts`, `kk.ts` and `zh.ts` map it to a translation, and a missing entry shows the English. `{name}` marks a value. The app root calls `useLang()`, so the whole tree re-renders when the language changes. Main-process strings that reach the person (the tray menu) are translated in the page and sent over. See [development.md](development.md#adding-a-language).

## The client and the engine are shared

`client/` and `engine/` are workspaces of the Plural repository this app lives in, so there is nothing to copy: change them there and the terminal, web and desktop clients all get the change. When the protocol changes, regenerate the types (`npm run gen --workspace client`) and use a matching `plural-host` (the repository's `.venv/bin/plural-host`, or `PLURAL_HOST_CMD`).
