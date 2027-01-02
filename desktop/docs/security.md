# Security

Plural Code puts other people, an AI agent and web pages next to your files. This page says what runs where, what can reach what, and which checks stand in between.

## What runs where

| Part | Runs on | Can touch |
| --- | --- | --- |
| The agent and its tools | The host's computer, inside `plural`, in the session's project folder | What the engine's sandbox and the session's permission mode allow, and what the host approves |
| `plural` processes | The host's computer, started by the app's main process | The project folder, `~/.plural` (settings, keys, sessions) |
| The app's main process | Your computer | Starts engine processes, runs git and the host's own terminals in hosted folders, reads the clipboard on ask, holds the voice keys |
| The app's page (renderer) | Your computer, sandboxed | Only the methods `window.plural` exposes |
| Guests | Their own computers | Their prompts reach the host's agent. They never touch the host's files directly |
| A lent agent | The guest's computer, in the folder the guest picked | That folder only. Only the report goes back to the room |
| The relay | Plural's server | Forwards room traffic for shared sessions. Sessions on "this computer only" do not use it |

A session someone else hosts runs on their computer. Joining one runs nothing on yours, except a task you take for an agent you lend.

## The approval model

The host decides what the agent may do.

- The **permission mode** (ask before changes, accept edits, plan mode, auto mode, danger mode) sets what the agent does without asking. Only the host changes it.
- Anything outside it waits for the host: allow once, allow for the session, reject, or block. Each request shows the tool and its target, and long ones must be opened in the session before they can be allowed, including from the menu bar.
- An approval to open a folder outside the project grants read access only.
- **Rules**, under Agent in the panel beside the chat, list what is allowed and refused without asking, and the host can remove them.
- Guests cannot answer approvals. A guest's prompt can be held for the host's review, and a new guest can be made to knock before joining.
- Teammates' lent agents and the organization's other sessions are separate tools (`teammate`, `ask_session`) with their own policy under Agent, Helpers: ask me, allow, or off.

## The window

The `BrowserWindow` runs with `contextIsolation: true`, `sandbox: true` and `nodeIntegration: false`. The page reaches the computer only through `electron/preload.ts`, and every handler in `electron/main.ts` checks its arguments:

- **Navigation.** The window never navigates away from the app. Links open in the system browser, and only `http(s)` ones. New windows are always denied.
- **Opening links.** `plural:open-url` opens only `https://` addresses on `t.me`, `plrl.host`, `docs.plrl.host`, `github.com` and `skills.sh`.
- **`plural://` links.** Only the installed app takes the scheme, never a development build. A link is read only for `#join=` (a session) or `#org=` (an organization's invite), at most 4096 characters, and fills in the join form or shows the invite: nothing joins until the person presses Join. A session link is read like a pasted one, so a room behind another relay is still refused.
- **Revealing folders.** `plural:reveal` and `plural:open-in-editor` take a room, not a path: the daemon says which folder that room works in, and only that folder (or a file inside it) is shown in Finder, without opening anything in it, or opened in an editor.
- **Files the chat names.** The host can open a file the chat names also from outside the session's folder, to read. The daemon reads it for the apps on this computer only, nothing of it goes to the room, and what is protected (`.env`, `~/.ssh`, keychains) stays closed. It cannot be changed from there. A file that is not text opens in the program the computer has for it when it is a document, a picture, a sound or a video (`plural:open-file`, `electron/documents.ts`); anything else, such as a script, an app or an archive, is only shown in its folder.
- **Deleting a session** accepts only a room id of the exact form `r_` plus 26 characters.
- **The clipboard** is read only when the join dialog opens, to offer a link you just copied, and at most 4096 characters.
- **Content Security Policy.** The built page allows scripts from the app itself only (`script-src 'self'`, no inline script), frames from `http:` and `https:` only, no plugins (`object-src 'none'`), and no `<base>` (`base-uri 'none'`). A `javascript:` address therefore cannot run with access to `window.plural`.
- **User-Agent.** The relay serves Plural clients only, so the app sends `plural/<version> (desktop)` for its requests.

## The preview frame

The preview shows a page from the host's dev server, or a site on the internet the host (or the agent, with the host's approval) opened. Either may run any script. It is kept away from the app:

- Only an `http:` or `https:` address without a user name or password, on another origin than the app's, may load in the frame; anything else loads `about:blank`. A frame on the app's own origin could reach `window.plural`.
- The host's window loads `http://localhost:<port><path>`. Guests load the address the host hands out, a path on the relay the session runs on; they never connect to the host's computer directly.
- A site on the internet loads from its own address in every viewer's frame. Neither the relay nor the host fetches it, so it cannot be used to reach the relay's or the host's network. Its origin always shows in the address bar, before any title, with "Everyone sees this site"; an address the agent opened says "Opened by the agent". The host approves a site the agent wants to open, since it puts a page in front of everyone.
- The address field checks the address before it is sent (http/https only, at most 2048 characters, no user name or password), and the host checks it again.
- The main process refuses any frame navigation that is not `http(s)` or `about:blank`.
- The frame is sandboxed with `allow-scripts allow-forms allow-same-origin` only: no popups, no downloads, no `alert`/`confirm`/`prompt` dialogs, no top-level navigation of the app. Electron cannot tell which frame asked for a new window, so only the app's own page may open one; its links open in the system browser.
- It gets no permissions (below).

## The browser

Each tab is a `<webview>` that the main process sets up itself (`electron/browser.ts`), whatever the app's page asks for:

- Its own sandboxed process, with context isolation, no node and no preload, so nothing of `window.plural` is there.
- Only `http:` and `https:` pages, on load, on a link and on a redirect. A window a page opens becomes a tab.
- Two sets of cookies: `persist:plural-browser` for the sites a person opens, and one in memory for each session's work. The agent's steps run only in the second, which the main process checks by the page's own partition.
- Every permission is refused except writing text to the clipboard after a click.

## Microphone and other permissions

Only the app's own page may use the microphone, for voice input:

- The permission request handler grants `media` only to the main window's own top frame, on the app's own origin (the `file://` page, or the dev server in development), and never video.
- Every other permission, and every request from the preview frame, is refused.
- macOS asks for microphone and speech recognition permission in the name of Plural and of its speech helper; the usage sentences are in `package.json` (`NSMicrophoneUsageDescription`, `NSSpeechRecognitionUsageDescription`).
- Recordings go to a temporary folder for the helper and are deleted after transcription, or to the Whisper endpoint when that is the way voice is set up.

## Git path checks

The Changes tab runs git in a hosted session's folder (`electron/git.ts`, `electron/gitHistory.ts`):

- Git runs only for rooms this app hosts, in that room's folder, looked up in the main process. The page names one of that folder's repositories by its path in it, checked like any other path below, and it has to be a real folder with a `.git` of its own.
- Every command uses `execFile` with an argument list, never a shell string, with prompts off (`GIT_TERMINAL_PROMPT=0`) and a 30 second timeout (two minutes to fetch, ten to push, which runs the repository's own checks).
- The repositories of the folder are read without being asked for, so looking at one runs no program it names. The file monitor is off (`core.fsmonitor=false`), and so are hooks, except for a commit and a push, which run the repository's own checks as in a terminal. A repository whose own config names a program for git to run (a filter, a diff or merge tool, a hook, a git-lfs extension) is refused, with the setting named, and so is one with a submodule that does. The usual git-lfs lines are let through. Programs that sign or that reach a remote are refused only for a commit, fetch, pull or push; in a partial clone those that reach the remote are refused for looking too, because git fetches missing files by itself.
- Every path is checked to stay inside the folder: no absolute paths, no `..`, no NUL bytes, and no folder on the way that is a symbolic link (the agent could make one pointing elsewhere).
- Staging, unstaging and discarding a hunk work only while it is still part of the file's current diff.
- Switching a branch takes only a branch git lists, and is never forced. Pulling only moves a branch forward.
- A push sends only the current branch, to the branch of the same name, and is never forced. It happens only on a click.
- Undoing a commit is a soft reset, and only while no remote branch has the commit.
- Resolving a conflict writes to the file only while the conflict on disk is the one that was shown, and never through a symbolic link.
- A commit or a stash is named by its full hash, which has to be one git knows, so a name is never read as an option.
- Nothing forces a push, resets hard or cleans. Discarding changes and deleting a stash ask first.

## Terminals

The host of a session can open terminals in its folder (`electron/terminals.ts`, ADR 0043). They are the person's own shell and are never shared:

- They run in the app's main process. The engine's daemon, which web pages and paired devices can reach, does not know of them, and the room protocol has nothing for them.
- Every `plural:terminal-*` call is checked to come from the app's own page, in the window's top frame. A frame, the preview included, gets nothing.
- The page names a room, not a folder: the daemon says where that room works. A browser and a joined session have no terminal.
- The agent does not read them. Selected text reaches the room only when the person adds it to a message and sends it.
- Output stays in memory, a bounded amount per terminal, and is not logged or counted.
- A link in the output opens only when clicked, only `http(s)`, and in the system browser. Programs cannot reach the clipboard through the terminal.
- The shell gets the person's environment without the app's own variables (`ELECTRON_*`, `NODE_OPTIONS`, `PLURAL_GUI_*`).

## Reporting a problem from the app

**Report** on a problem, on a view that broke, in **Settings, About**, in the Help menu and in the search opens a dialog. It shows every line that would go: the person's own words, and details they can leave out (the app's version, the system, the language, the window's size, whether the engine runs, and the last 15 errors with their place in the app's code). Links, addresses, keys, session ids and paths are taken out of the errors (`app/src/state/bugReport.ts`). The account's email goes only while its box is ticked.

It is sent only on **Send**, to the same PostHog project as usage data (EU) as a `bug_report` event with a random id of its own, so it is not tied to usage data and does not depend on that choice. The main process checks its shape and size and sends it. A build that sends nothing (`PLURAL_NO_ANALYTICS=1`, development) offers only to copy it. Nothing is reported by itself.

## Secrets stay in the main process

- **AI provider keys** are saved by `plural agent key` in `~/.plural/credentials.json`, shared with every room on this computer. The page sends a key once to save it and never reads it back.
- **Whisper keys** for voice are read by the main process when it transcribes; the page only gets the text.
- **The Plural account** sign-in runs in `plural login`; the app gets the email, not the credentials.
- **What the app showed last** (the titles and folders of sessions, the account's email, the organizations, which AI is set up) is stored in the window's storage, so the next start shows it at once. No key, not even its end, and no message is in it. A browser stores none of it.
- **Join passes** that rejoin a room as the same person are stored in the window's storage, like the web client's.

## Reporting a problem

Report security issues privately to the Plural maintainers rather than in a public issue.
