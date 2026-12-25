# Architecture

Plural Code is a thin desktop shell around Plural's engine. The engine (`plural`, Python) runs the agent, the tools, approvals and the room protocol. The app starts engine processes, connects to rooms over WebSocket with Plural's TypeScript client, and draws them.

## Processes

```mermaid
flowchart LR
  subgraph App["Plural Code (Electron)"]
    R["Renderer<br/>React page (app/)"]
    P["Preload<br/>window.plural bridge"]
    M["Main process<br/>electron/*.ts"]
    R -- "ipcRenderer.invoke" --> P --> M
  end
  M -- "socket, started when nobody answers" --> D["plural daemon<br/>rooms, sessions, agent setup"]
  D -- "spawns one per room" --> H1["plural host<br/>project folder A"]
  D -- "spawns" --> H2["plural host<br/>project folder B"]
  M -- "spawns commands" --> C["plural whoami / login / team"]
  M -- "speech helper" --> S["plural-speech (Swift)"]
  R -- "WebSocket, @plural/client" --> H1
  R -- "WebSocket, @plural/client" --> H2
  H1 <-- "relay tunnel (shared sessions)" --> Relay[("Plural relay")]
  R -- "WebSocket (joined sessions)" --> Relay
  Relay <--> Other["Someone else's plural"]
```

### Main process (`electron/`)

| File | Job |
| --- | --- |
| `main.ts` | The window, the app menu, IPC handlers, the global quick-prompt shortcut, permission and navigation rules, startup and shutdown |
| `rooms.ts` | The rooms this app started on the daemon, so it ends them when it quits |
| `services.ts` | One-shot engine commands: `whoami`, `login`, `logout`, `team …` |
| `git.ts` | Git for the Changes tab, limited to the repositories of a hosted session's folder |
| `documents.ts` | Which files the chat names may open in another program |
| `terminals.ts` | The host's own terminals in a hosted session's folder, never shared (ADR 0043) |
| `gitHistory.ts` | The same for commits, who wrote each line, and stashes |
| `voice.ts` | Speech to text: the macOS helper first, Whisper (OpenAI or Groq) as a fallback |
| `tray.ts` | The menu bar icon: a count of what waits, with approvals answerable from its menu |
| `preload.ts` | The `window.plural` bridge, the only way the page reaches the computer |

The main process and the preload are bundled by esbuild into `dist-electron/main.cjs` and `dist-electron/preload.cjs` (`scripts/build-electron.mjs`). On a Mac with `swiftc`, the same script compiles `native/speech.swift` into `dist-electron/plural-speech`, which the packaged app carries as an extra resource.

### Preload (`electron/preload.ts`)

The window runs with `contextIsolation`, `sandbox` and no Node integration. The preload exposes one object, `window.plural`, whose methods each map to one IPC channel (`plural:daemon`, `plural:git-diff` and so on). The page's typed view of it is `app/src/platform.ts`.

### The page (`app/`)

The page is the repository's `app/` workspace, shared with the browser: the same screens run in the desktop app and in a browser (`npm run dev --workspace app`). What a screen needs from its surroundings is `shell()` (`app/src/platform.ts`): in the app it is the preload's `window.plural`, in a browser `app/src/shell/browser.ts`, which does what a page can and says what needs the app. `shell().can` says what only one of them offers.

A React 19 page built by Vite, styled with Tailwind CSS v4 and HeroUI v3, with UI primitives in `app/src/components/ui` adapted from T3 Code.

| Folder | What is there |
| --- | --- |
| `app/src/App.tsx` | The shell: sidebar, welcome screen, the mounted sessions, mission control, settings, dialogs |
| `app/src/components/` | Views. `SessionView` is one session; `details/` is the side panel (people, changes, skills, plugins, MCP, crew, rules, usage, trace); `canvas/` is the preview, the board and the wide diff; `chat/` is the timeline and composer; `setup/` is onboarding and settings |
| `app/src/session/` | Hooks for one session: the connection (`useSession`), git in its folder (`useChanges`, which the Changes tab and the wide diff share), sending prompts (`useSubmit`), attachments, voice, lending an agent |
| `app/src/state/` | App-wide stores (below) |
| `app/src/lib/` | Pure helpers: branches, board drawing, the rows and words of a diff, code colours, pricing, join links, connectors, commands |
| `app/src/i18n/` | Languages |

## How sessions run

### Hosted sessions

The rooms are the daemon's (ADR 0022). The page asks the daemon through `window.plural.daemon`, one call that the main process checks against a list of what a page may ask and sends over the daemon's socket in the data directory (`daemon.sock`, the user's alone). The first call that finds no daemon starts one, from the engine this app uses.

Opening a folder:

1. The main process shows the folder dialog and tells the daemon the path, which the daemon answers with an id (`POST /v1/folders`). The page holds the id and the path for showing; a page cannot name a path to the daemon, which is why the dialog is the main process's.
2. The page starts the room (`POST /v1/rooms` with the id, or `POST /v1/sessions/{room}/resume` to continue a saved session). The daemon starts `plural host` and answers with its host link and guest link.
3. The daemon configures the agent from the settings and keys saved in `~/.plural` (by the app or `plural agent`), so every room on this computer uses the same model.

Each room is its own `plural` process, started by the daemon. Every room goes through the Plural relay; there is no other way to invite people. The relay lets one computer open five rooms at once, so the app keeps at most four (`MAX_HOSTED`) and leaves one for a room started from the command line. Starting a fifth ends the one looked at least recently (`touch` in `state/rooms.ts` records what is on screen). A room that stays on this computer, with no relay, exists only for a helper's private work when the agent is lent (`local` on the start call).

The daemon outlives the app, so the main process remembers the rooms the app started (`electron/rooms.ts`) and ends them when the app quits, or when it gets a `SIGINT` or `SIGTERM`. A room started anywhere else (the web, `plural host`) is not the app's to end; the sidebar shows it, and a room `plural host` runs can be opened but not ended here.

The page then connects to the host link with `SessionClient` from `@plural/client`, the same client the web app uses. Sessions opened in the window stay mounted and connected, so switching between them is instant.

### Joined sessions

A link someone else sent (a `wss://` room address, a `plrl.host/?join=` link, or an old `plural join …` line, all parsed by `app/src/lib/joinLink.ts`) is opened directly from the page. No local process runs; the WebSocket goes to the relay, which forwards to the host's computer. `app/src/state/joined.ts` remembers joined rooms, and `app/src/lib/saved.ts` keeps the pass the host hands back on welcome so a rejoin is the same person again.

### Lending an agent

A guest can lend their own agent to a room. When the room's agent hands it a task, the app starts a local, unshared session in a folder the guest picked, runs the task there, streams its steps back to the room as progress lines and returns the last answer as the report (`src/session/lend.ts`).

## The protocol client (`@plural/client`)

`@plural/client` (`client/` at the repository root) is Plural's TypeScript client, shared with the web app. It has:

- the protocol types and JSON schemas for commands and events;
- `SessionClient`, the WebSocket connection with reconnects;
- `Projection`, the reducer that turns the event stream into session state (participants, approvals, questions, run, queue, board, preview, policy, usage);
- the feed and presenter helpers (`label`, `PERMISSION_LABELS`, mentions, commands, the context meter).

`@plural/engine` (`engine/` at the repository root) holds what the main process needs to start and talk to the daemon and the host: `daemon-start.ts`, `daemon-routes.ts`, `daemon-forward.ts`, `host-process.ts`, `control.ts` (the host's control channel), `presets.ts`, `tools.ts`, `extras.ts`, `paths.ts` and `private-dir.ts`. The main process imports `@plural/engine/<module>`.

Both are workspaces of the repository, TypeScript sources bundled into the app; they are not published packages.

## State stores

The first frame of a start shows what the app showed last (`app/src/lib/remembered.ts`): the lists, the account and the agent, until the engine and the hub answer. The engine starts beside the window, not when the page first asks for it.

Small external stores read with `useSyncExternalStore`, each kept in the window's `localStorage` where it persists:

| Store | Holds |
| --- | --- |
| `state/setup.ts` | The engine, the account and the provider catalog, read once and refreshed on ask |
| `state/preferences.ts` | Notifications, sidebar, confirmations, send key, hold to talk, crew strip, agent steps, default chat mode |
| `state/appearance.ts` | Light or dark, accent, wallpaper, dim and halftone |
| `state/joined.ts` | Sessions joined on other computers |
| `state/profile.ts` | The person's orb or photo |
| `state/rooms.ts` | The rooms and saved sessions as the daemon lists them, the folder ids it gave, and which room to end to make room |
| `state/agent.ts` | The AI set up through the daemon, with the results the screens show |
| `state/mission.ts` | Live cards for every session (below) |
| `lib/branches.ts` | Which session was branched from which, and a prompt to resend in a retry branch |
| `lib/pricing.ts` | Each room's budget |

Per-session state (the projection, the feed, the connection) lives in the `useSession` store for that session.

## Mission control watchers

`app/src/state/mission.ts` keeps a card for every session the app hosts or joined: its status (approval, question, running, idle, offline), what the agent does now, who is there, how full the context is, and what waits for this person.

- A session open in the window already has a connection, so mission control borrows its store.
- Any other session gets one light watcher: a `SessionClient` and a `Projection`, nothing else.
- `app/src/state/missionBridge.ts` tells the store which sessions exist; watchers start and stop to match. A refused watcher retries with a doubling delay.
- A joined room is watched only when this computer holds a pass from an earlier welcome, because an invite may work only once.

The same cards feed three places: mission control, the quick prompt, and the menu bar icon. The page sends the tray its waiting items already translated (`plural:tray`), and tray actions come back through the page, which knows the session.

## i18n

`app/src/i18n/index.ts` keeps the current language and a `t(text, values)` function. English text is the key; `ru.ts`, `kk.ts` and `zh.ts` map it to a translation, and a missing entry shows the English. `{name}` marks a value. The app root calls `useLang()`, so the whole tree re-renders when the language changes. Main-process strings that reach the person (the tray menu) are translated in the page and sent over. See [development.md](development.md#adding-a-language).

## The client and the engine are shared

`client/` and `engine/` are workspaces of the Plural repository this app lives in, so there is nothing to copy: change them there and the web and desktop apps both get the change. When the protocol changes, regenerate the types (`npm run gen --workspace client`) and use a matching `plural` (the repository's `.venv/bin/plural`, or `PLURAL_HOST_CMD`).
