# Plural Code

The desktop app for [Plural](https://plrl.host), the shared coding-agent room.

![A Plural Code session: the conversation with the agent, a file edit as a diff, and the sidebar of projects](docs/images/session.png)

Plural lets a team work with one coding agent together. The host runs a session on their computer, in a project folder. Teammates join with a link. Everyone prompts the same agent (Claude Code, Codex, or a model behind an API key) and sees the same work as it happens, and the host approves what the agent may change. Plural Code is the desktop client for this: it hosts sessions on your computer, joins sessions other people host, and keeps an eye on all of them at once.

It is an Electron app with React 19, Tailwind CSS v4 and HeroUI v3. Its layout and UI primitives are adapted from [T3 Code](https://github.com/pingdotgg/t3code) (MIT License, see [../app/THIRD_PARTY_NOTICES.md](../app/THIRD_PARTY_NOTICES.md)). The sessions themselves run in Plural's engine, `plural`.

## Contents

- [Download](#download)
- [Feature tour](#feature-tour)
- [Quick start](#quick-start)
- [How the app finds the engine](#how-the-app-finds-the-engine)
- [Languages](#languages)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Documentation](#documentation)

## Download

- Apple silicon (M1 and newer): [Plural-Code-arm64.dmg](https://github.com/Plural-Organization/Plural/releases/latest/download/Plural-Code-arm64.dmg)
- Intel: [Plural-Code-x64.dmg](https://github.com/Plural-Organization/Plural/releases/latest/download/Plural-Code-x64.dmg)

Open the `.dmg` and drag Plural to Applications. The app carries Plural's engine, `plural`, so there is nothing else to install. All versions are on the [releases page](https://github.com/Plural-Organization/Plural/releases).

### How to open the first time

The app is not notarized by Apple yet, so macOS stops it the first time ("Apple could not verify Plural"). To open it anyway:

1. In Applications, right-click (or Control-click) Plural and choose **Open**, then **Open** again.
2. If there is no Open button (macOS 15 and newer), try to open Plural once, then go to **System Settings, Privacy & Security**, scroll to the message about Plural and click **Open Anyway**.

This is needed once. Only if both fail, remove the quarantine flag in Terminal as a last resort:

```sh
xattr -dr com.apple.quarantine /Applications/Plural.app
```

### Linux

- x64, Debian and Ubuntu: [Plural-Code-amd64.deb](https://github.com/Plural-Organization/Plural/releases/latest/download/Plural-Code-amd64.deb)
- arm64, Debian and Ubuntu: [Plural-Code-arm64.deb](https://github.com/Plural-Organization/Plural/releases/latest/download/Plural-Code-arm64.deb)
- x64, any distribution: [Plural-Code-x86_64.AppImage](https://github.com/Plural-Organization/Plural/releases/latest/download/Plural-Code-x86_64.AppImage)

```sh
sudo apt install ./Plural-Code-amd64.deb   # then start Plural from the menu, or run plural-code
```

The AppImage needs no install: make it executable (`chmod +x`) and run it. On Ubuntu 24.04 and newer an AppImage is not allowed to start its sandbox, so use the `.deb` there.

Not on Linux yet: the app does not update itself (install the newer package over the old one), "Open in editor" is missing, and voice needs a Whisper key, since on-device speech is a macOS service.

### Windows

- x64: [Plural-Code-x64.exe](https://github.com/Plural-Organization/Plural/releases/latest/download/Plural-Code-x64.exe)

Run the installer; it installs for your user and needs no administrator. The app carries Plural's engine. The installer is not signed yet, so Windows SmartScreen warns the first time: choose **More info**, then **Run anyway**.

The agent runs its commands in bash, which Windows does not have. Install [Git for Windows](https://git-scm.com/download/win), which brings one, or name a `bash.exe` in the `PLURAL_BASH` environment variable. The bash that starts WSL is not used: it would run commands in another system.

Not on Windows yet: the app does not update itself (run the newer installer), "Open in editor" is missing, and voice needs a Whisper key.

## Feature tour

### Start or join a session

Open a project folder to host a session there, or paste a link a teammate sent. The panel on the right shows what this computer is set up with: the AI and the Plural account.

![The welcome screen with "Open a project folder" and "Join with a link"](docs/images/welcome.png)

### Approve what the agent does

In the default mode the agent asks before it changes anything. The host answers above the message box: allow once, allow for the rest of the session, reject, or block.

![An approval card: the agent wants to edit index.html](docs/images/approval.png)

### Mission control

Every session this app hosts or joined, on one screen. Each card says what the agent is doing, and approvals and questions can be answered right from the card.

![Mission control with one session waiting for approval and one with a question](docs/images/mission-control.png)

### Quick prompt

`⌥Space` opens a prompt box from anywhere on the computer. Type, pick the session, press Enter.

![The quick prompt over mission control, with two sessions to send to](docs/images/quick-prompt.png)

### The agent's questions

When the agent needs a decision, it stops and asks. Pick an answer with the mouse or the keys 1 to 4, or write your own.

![The agent asks where the todos should be saved, with four options](docs/images/agent-asks.png)

### Changes

The Changes tab reads git in the session's folder, also when it holds several repositories: pick one, switch its branch, fetch and pull. It shows changed files with line counts, staging, discarding (it always asks first) and a commit box that can write the message for you. Click a file and every change opens in a wide view, in one column or side by side, with the code coloured and the changed words marked; there each change can be staged or discarded by itself.

![The changes of a repository side by side, beside the Changes tab](docs/images/changes.png)

### Terminal

The host can open terminals in the session's folder: a card on the right, with a tab for each. They are your own shell, and nobody in the session sees them or can ask for them; the agent does not read them either. A local address a program prints opens in a tab of the browser, which only you see. Text you select can be added to your message, which everyone in the session sees. What runs goes on while the card is closed, and ends with the session or the app. There are no terminals in a browser or in a session you joined.

### Branches

The host can branch a session before any prompt, or retry a prompt in a new branch. The header shows the session's family and opens any branch.

![The branches menu: the original session and a branch made before a prompt](docs/images/branches.png)

### Browser

On the computer the session runs on, the preview is a browser with tabs. Type a port, an address or words to search for. Only you see your tabs; "Show to everyone" shares a page with the session. Ask the agent to try what it built and it clicks and types in a tab of its own, while you watch. It never sees or uses the sites you opened yourself, so your sign-ins stay yours. Files open in tabs too.

### Preview and board

Share a site running on your computer, and everyone in the session sees it beside the chat; it reloads when the agent changes files. The board is a shared whiteboard that people and the agent draw on, and a sketch can be sent to the agent.

![The preview pane showing the demo todo app](docs/images/preview.png)

![The board pane with a sketch of a phone screen](docs/images/board.png)

### Crew

Sub-agents show up as a small pixel crew while they work. Agent, Helpers in the panel beside the chat turns sub-agents on and off, adds new ones from templates, and decides whether the agent may ask teammates' lent agents and the organization's other sessions.

![The helpers while the explore sub-agent works](docs/images/crew.png)

### Usage and budget

The token count under the message box opens what the session spent: tokens in and out, cache reads, a rough price per model and per sub-agent, and an optional budget.

![The usage popover with spending by model and by sub-agent](docs/images/usage.png)

### Join a session

![The join dialog with a pasted link and its preview](docs/images/join.png)

### Settings and themes

The app speaks English, Russian, Kazakh and Chinese, has light and dark themes, accent colours and wallpapers.

![Settings, General section, with the language menu open](docs/images/settings.png)

![A session in the light theme, with the board open](docs/images/light-session.png)

More on each feature in [docs/features.md](docs/features.md).

## Quick start

### Prerequisites

- macOS, Windows or Linux. What Windows and Linux do not have yet is under [Download](#download).
- Node.js 22 or newer.
- Plural's engine, `plural`. Either install Plural:

  ```sh
  curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh
  ```

  or work in the Plural repository, which this app is the `desktop/` folder of, with its virtual environment set up (`uv sync` creates `.venv/bin/plural`).
- An AI the engine can run: Claude Code or Codex signed in with their own account, or an API key. The app's first-run setup walks through this.
- Xcode command line tools (optional). With `swiftc` present, the build also compiles the on-device speech helper for voice input.

### Run it

```sh
npm ci
npm run dev        # Vite with hot reload, and the app on top of it
```

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run build` | Builds the page with Vite into `dist/` and the main process, preload and speech helper into `dist-electron/` |
| `npm start` | Builds, then runs the built app |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run dist:mac` | Builds and packages `.dmg` and `.zip` files for Apple silicon and Intel into `release/` |

The packaged app is signed ad hoc and not notarized yet, so macOS asks for confirmation the first time it opens. See [docs/development.md](docs/development.md#packaging-and-signing).

## Updating

On a Mac the installed app updates itself, and never restarts by itself. When it starts, and every few hours, it looks at the newest release of Plural and downloads the zip of this chip in the background, checks it against the release's `.sha256` and unpacks it beside the app. Then a card in the sidebar says it is ready, with **Restart** and **Later**; **Settings, About, Updates** and **File, Check for Updates…** offer the restart too. Whoever does not restart gets the new version when they quit: the apps are swapped after the old one has ended (not when the computer shuts down, which could cut the swap in half). A restart stops the sessions this app runs, as quitting does, and asks first when a program still runs in a terminal. The built-in Electron updater needs a Developer ID signature; this one does not, and a file the app downloads itself carries no quarantine mark. It needs the folder holding `Plural.app` to be writable (Applications is, for an admin), and a release without a checksum file is not installed. The new app replaces the engine's daemon when it opens.

## How the app finds the engine

Every session and every account, team, agent action goes through `plural`. The app looks for it in this order:

1. `PLURAL_HOST_CMD`, if set: the command to run, split on spaces, so it can carry arguments (`uv run plural`).
2. The engine of the repository this app is in, at `.venv/bin/plural` (the app is the repository's `desktop/` folder), or of the checkout `PLURAL_REPO` names. Use this while developing, since the checkout has the newest protocol.
3. The engine the installed app carries (`plural` in the app's resources, the same release as the app). A daemon that is still running from an older engine, for instance after the app was updated, is ended when the app opens (after a yes, if sessions run on it) and the engine of the app starts instead; a daemon at the same version or newer is never touched.
4. `plural` on `PATH`. Opened from the Dock, an app gets a short `PATH`, so the app adds `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, where the installer puts it.

If none is found, the first-run setup offers to install it in a Terminal window you can watch.

The engine's daemon is also what the web page at plrl.host talks to, and it starts with the app. **File, Open at Login** (macOS and Windows, installed app) opens the app, without its window, when you log in, so the page finds the engine running after a restart. It is off until you turn it on.

## Languages

English, Russian (Русский), Kazakh (Қазақша) and Chinese (中文). The app starts in the system language when it has it and English otherwise; change it in Settings, General. The agent answers in the language you write to it, whatever the app's language. See [docs/development.md](docs/development.md#adding-a-language) to add one.

## Keyboard shortcuts

On Windows and Linux, `⌘` is `Ctrl` and `⌥` is `Alt`. Settings, Shortcuts gives other keys to the first ones here: the quick prompt, search (`⌘K`), a new session, joining, mission control, back and forward (`⌘[` `⌘]`), the sidebar, the panel beside the chat, the board, the preview and the microphone.

| Shortcut | Where | What it does |
| --- | --- | --- |
| `⌘N` | Anywhere | New session in the most recent project (or pick a folder) |
| `⌘J` | Anywhere | Join a session with a link |
| `⌘⇧M` | Anywhere | Show or hide mission control |
| `⌥Space` | Any app | Quick prompt. `PLURAL_QUICK_SHORTCUT` picks another accelerator over the one in Settings, `off` turns it off |
| `⌘B` | Anywhere | Show or hide the sidebar |
| `⌥↑` `⌥↓` | Anywhere | Previous or next channel, discussion, session or message in the sidebar; it opens when you let go, `Esc` cancels |
| `⇧↑` `⇧↓` | Outside a field with text | The same |
| `⌥⇧↑` `⌥⇧↓` | Anywhere | Previous or next unread channel, discussion or message |
| `⌘⌥↑` `⌘⌥↓` | Anywhere | Previous or next organization, your own sessions included |
| `Ctrl Tab` `Ctrl ⇧Tab` | Desktop app | Step through the rooms opened last; it opens when you let go of `Ctrl`, `Esc` cancels |
| `⌘1` to `⌘9` | Desktop app | `⌘1` your own sessions, `⌘2` onward the organizations in order |
| `⌘I` | Session | Show or hide the panel beside the chat |
| `⌘⇧P` | Session | Show or hide the preview |
| `` ⌃` `` | Session you host | Show or hide the terminal |
| `⌘⇧B` | Session | Show or hide the board |
| `⌘⇧V` | Message box | Start or stop the microphone |
| Hold `⌥` | Message box | Talk while held, when "Hold ⌥ to talk" is on in Settings, Chat |
| `Enter` or `⌘Enter` | Message box | Send, as chosen in Settings, Chat. `⇧Enter` adds a line |
| `Tab` | Message box | Accept a `/` command or `@` mention suggestion |
| `1` to `4` | Agent's question | Pick an answer |
| `↑` `↓` | Quick prompt | Pick the session to send to |
| `⌘Enter` | Changes commit box | Commit |
| `⌥↑` `⌥↓` | Wide diff | Go to the previous or the next change |
| `⌘Z` | Board | Undo your last mark |
| `Delete` | Board | Delete the selected mark |
| `/` | Settings | Search settings |
| `Esc` | Dialogs, mission control, settings, wide diff | Close |

## Documentation

- [docs/features.md](docs/features.md): every feature in depth.
- [docs/architecture.md](docs/architecture.md): processes, how sessions run, state, mission control, i18n, and the client and engine packages it shares with the rest of the repository.
- [docs/development.md](docs/development.md): setup, the dev loop, checking the UI with screenshots, packaging, adding a language, conventions.
- [docs/security.md](docs/security.md): what runs where, approvals, the preview frame, git path checks, permissions and secrets.
