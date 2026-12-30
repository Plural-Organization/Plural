# Features

What each part of Plural Code does, and how to use it. For how it works inside, see [architecture.md](architecture.md).

- [First run](#first-run)
- [Sessions](#sessions)
- [Joining a session](#joining-a-session)
- [Approvals and permission modes](#approvals-and-permission-modes)
- [Who the agent answers](#who-the-agent-answers)
- [The agent's questions](#the-agents-questions)
- [Mission control, quick prompt and the menu bar](#mission-control-quick-prompt-and-the-menu-bar)
- [Organizations](#organizations)
- [Sub-agents and helpers](#sub-agents-and-helpers)
- [Teammates lending agents](#teammates-lending-agents)
- [Sessions asking sessions](#sessions-asking-sessions)
- [Changes](#changes)
- [Branches](#branches)
- [Browser](#browser)
- [Preview](#preview)
- [Board](#board)
- [Attachments](#attachments)
- [Voice](#voice)
- [Usage and budget](#usage-and-budget)
- [The panel beside the chat](#the-panel-beside-the-chat)
- [Settings](#settings)

## First run

The first time it opens, the app asks one thing in one window: **Who will do the work?** An agent app you already pay for and are signed in to (Claude Code, Codex and others), an API key, or a model on this computer. Switch any time in Settings, AI provider, or per session from the model menu under the message box.

If Plural's engine is missing, the app offers to install it first, in a Terminal window you can watch. After the agent is chosen it lists the folders Claude Code and Codex worked in, to open as projects; nothing is copied until you open a session.

"Set up later" skips all of it. Short lessons are in Settings, Learning. Sign in to your Plural account in Settings, Account, to share sessions and join an organization.

![The welcome screen](images/welcome.png)

## Sessions

A session is one conversation with an agent in one project folder. Open a folder (`⌘N` starts a new session in the most recent one), and the app starts a `plural` for it. The sidebar groups sessions by project; a green dot means the session is running.

![A session with a conversation and a diff](images/session.png)

- **Prompting.** Type in the message box and press Enter (or `⌘Enter`, as set in Settings, Chat). `/` lists commands and skills, `@` mentions people and the agent. A message sent while the agent works reaches it after its current step.
- **The timeline.** Your prompts on the right, the agent's answers as prose, and tool calls as compact rows (`read`, `edit`, `bash`). An edit opens as a diff with line numbers. Long runs fold their older steps behind one toggle so the answer stays in view.
- **Stopping.** The host can stop a run with the stop button in the message box.
- **Header.** The title, the folder (click to show it in Finder), who else is here, Copy link with more ways to invite beside it, and a button for [the panel beside the chat](#the-panel-beside-the-chat) (`⌘I`) while it is hidden. The more menu has the room's settings, the trace, plugins and forking.
- **Invites.** A new session is only on this computer. Copy link opens it to others through the Plural relay: whoever has the link can watch for 24 hours and ask to write. The arrow beside it has a one-use invite to write, the permanent room link, and resetting or closing them.
- **Stopping and deleting.** Stopping ends the host process; the session stays in the sidebar and resumes when opened. Deleting ends it for everyone and removes its history from this computer, after a confirmation (turn the confirmation off in Settings, General).
- **Limits.** A computer runs up to 30 sessions at once; after that the app asks which one to end. The relay carries up to 20 shared sessions for an account.

## Joining a session

`⌘J` or "Join with a link" opens the join dialog. Paste what the host sent: a `wss://` room link, a `plrl.host` link with `?join=`, or an old `plural join …` line. A link already on the clipboard is offered when the dialog opens. Before you join, the dialog reads the link and shows whether the host lets you straight in or asks first. Pick the name the room will call you, and join.

![The join dialog](images/join.png)

A joined session runs on the host's computer. You prompt the same agent and see the same work; the host approves the agent's actions. Joined sessions stay in the sidebar until you leave them, and the app remembers the pass the host gave you, so coming back makes you the same person again.

## Approvals and permission modes

The agent asks before it does something the session's permission mode does not allow. The host sees the request above the message box, with the tool and what it touches, and a timer:

- **Allow once**: this call only.
- **For the session**: this tool with this target, without asking again in this session.
- **Reject**: this call is refused and the agent is told.
- **Block**: refuse it now and from now on.

![An approval waiting above the message box](images/approval.png)

Guests see that the agent is waiting on the host. The permission mode, under the message box, sets how much the agent does without asking: ask before changes, accept edits, sandboxed commands (Mac), plan mode, or auto mode. The danger zone is turned on with `/danger on`. Only the host can change it.

The host can also gate people: "Ask me before letting someone in" makes each new guest knock, and "Guests' prompts: Wait for my review" holds a guest's prompt until the host sends it on.

## Who the agent answers

In a session for several people, the badge under the message box says who the agent answers:

- **Every message**: everything goes to the agent; `/team` writes to people only.
- **Only messages with @plrl**: plain messages are team chat, and a message that mentions `@plrl` goes to the agent.

The host switches it per session from the badge. Settings, Chat sets the default for new sessions.

## The agent's questions

When the agent needs a decision, it stops and asks with a card above the message box: a short label, the question, up to four answers with a sentence each, and a box to write your own. Pick with the mouse or the keys 1 to 4, then "Send answer". "Skip" lets the agent go on without an answer. Questions also show in mission control and the menu bar.

![The agent asking where to save todos](images/agent-asks.png)

## Mission control, quick prompt and the menu bar

**Mission control** (`⌘⇧M`, or the sidebar) shows a card for every session this app hosts or joined: its title and folder, a status (needs your approval, has a question, working, idle, offline), what the agent does right now ("Editing app.js"), who is there, and how full the agent's context is. Approvals can be allowed or rejected from the card; a question opens its session. Clicking a card opens the session.

![Mission control](images/mission-control.png)

**Quick prompt** (`⌥Space` anywhere on the Mac, even with the window in the background) is a small box over everything: type a prompt, pick the session with `↑` and `↓` (the most recent first, and the one on screen preselected), press Enter. Set `PLURAL_QUICK_SHORTCUT` to use another accelerator, or `off`. Settings, Shortcuts changes the keys too.

![The quick prompt](images/quick-prompt.png)

**The menu bar icon** shows how many things wait for you. Its menu lists each approval and question; approvals can be answered from a submenu, except long ones, which open the session so you can read the whole request first. It also opens the app, mission control and the quick prompt.

**Notifications.** Settings, General, Alerts chooses when the app sends a system alert that the agent finished, failed or waits for your approval: always, in the background (only when the window is not in front), or off.

## Organizations

An organization lets teammates share sessions in channels, join them, chat, and let their agents ask each other for help. Create one, or join with an invite link or code, from the rail on the left of the app. See [the docs](https://plrl.host/docs/workspaces). Organizations need a Plural account.

## Sub-agents and helpers

Sub-agents are helpers the agent hands a task to and gets a short report from: `explore` for read-only research, a reviewer, a test runner. They are defined as files in `.agents/agents`, `.claude/agents` or `.plural/agents`, in the project or your home folder, so Claude Code's agents work too.

While sub-agents work, a crew of pixel figures above the message box shows each one and what it is doing (turn it off in Settings, Chat). Agent, Helpers in the panel (`⌘I`) shows the same crew larger, and:

- lists the sub-agents with their model (fast or main) and whether they only read, with a switch to turn each off for this session;
- adds one from a template (reviewer, test runner, docs writer), saved to `.agents/agents` in the project;
- lists the commands and sub-agents running in the background, with a button to stop each;
- sets the policy for teammates' agents and the organization's other sessions: ask me, allow, or off.

![The helpers while explore works](images/crew.png)

What each sub-agent spent shows in the [usage popover](#usage-and-budget).

## Teammates lending agents

A guest can lend their own agent to the room from the session's more menu, "Lend my agent…", and pick a folder on their computer. The room's agent can then hand that agent a task (the `teammate` tool). The guest sees a card with the task in plain text and takes it or declines. A taken task runs in a new session of the guest's own, on their computer, in the folder they lent; its steps scroll by on the card and go back to the room as progress, and its last answer goes back as the report. Nothing else from that session reaches the room.

The host chooses in the more menu whose agent answers guests ("Mine, on this computer" or "Their own, if they lend one"), and under Agent, Helpers whether the agent asks before handing work to a teammate's agent.

## Sessions asking sessions

In a session shown in a channel, the agent can ask another running session of the organization a question (the `ask_session` tool). That session answers from its own repository, so an agent working on a web app can ask the API's session how an endpoint behaves. The host sets this to ask me, allow or off under Agent, Helpers, "The organization's other sessions". The question and the answer show in the timeline like other tool calls.

## Changes

The Changes tab of the panel reads git in the session's folder. It works for sessions this app hosts.

The folder may be a repository, hold several, or both. Repositories are looked for up to three folders down; hidden folders and `node_modules` are left out, and so is what a repository below holds itself.

![The changes of a repository side by side, beside the Changes tab](images/changes.png)

- **Repository menu**, when there is more than one: every repository with a filter, those with changes first, each with how many files changed and an icon for the kind (conflicts, modified, added, deleted). The tab opens on the first one with changes and stays at the one you pick; each keeps its own unsent commit message.
- **Branch line**: the current branch, push, and a "⋯" menu with the history, the stashes, stashing, fetching and refreshing. It refreshes on its own after the agent's tool calls.
- **Branch menu**: the local branches and the remote ones with no local branch, the last worked on first. Pick one to switch, or type a new name to create a branch from where you are. Uncommitted changes come along; when the other branch would overwrite them, git refuses and the tab names the files.
- **Fetch**, in the "⋯" menu, asks the remote for new commits. When there are some, **Pull** shows on the branch line; it only moves the branch forward: a branch with commits of its own is left as it is. Switching and pulling ask first while the agent works.
- **Push** shows how many commits the remote does not have yet, and is the button at the bottom when nothing is left to commit. It sends the branch to the branch of the same name, and the first time ("Publish") makes your branch follow it. It never forces: when the remote has commits yours does not, pull first.
- **Files** grouped as conflicts, modified, added, deleted and untracked, each with its line counts. Click a file to see it in the wide diff.
- **Stage and unstage** files with the checkboxes or "Stage all", and single hunks in the wide diff.
- **Discard** a file, or one hunk in the wide diff, where it leaves the staged changes too. Discarding always asks first; an untracked file is deleted.
- **Commit** what is staged, or everything with "Commit all". "Write it for me" fills the message from the changes themselves (a subject that names what was added, updated or removed, and the files with their line counts), without asking the agent. `⌘Enter` commits.
- **Undo commit** takes the last commit back while it is not on the remote: its changes are staged again, the files stay as they are, and its message is back in the box. The first commit and a merge are left to the terminal.
- **Stash** puts every change aside, new files too, and the **Stashes** list brings one back (and keeps it or takes it off the list) or deletes it, which asks first. Repositories inside this one are left alone.
- **History** lists the commits of the branch, with a dot on those not pushed yet. The clock on a file in the wide diff lists that file's commits, under its older names too.

Nothing in the tab forces a push, resets hard or cleans.

#### Conflicts

When a merge, a rebase or a stash stops on a conflict, the tab says so and lists those files first. In the wide diff each conflict has its own buttons: keep one side, named as git's markers name it, or both. The last one resolved in a file stages the file. A file that one side deleted, or one that is not text, is kept or replaced whole.

A file that still has conflict markers is not staged or committed. A merge is finished with the commit button, with the message git prepared. A rebase is continued in a terminal, or by the agent.

### The wide diff

All the changes against the last commit, one file under another, in the place of the chat; the button in its corner puts it beside the chat instead, and `Esc` closes it.

- **One column or two**, as you pick. Two need about 720 pixels, so a narrower view has one.
- **Colours** for the code, by the file's name, and a mark on the words that changed within a line.
- **Hidden lines** between the hunks open 20 at a time, from either end.
- **Stage, unstage and discard** each hunk of an edited file. A new, deleted or renamed file goes as a whole.
- **Who wrote each line**: a column with the author and the age of every line of the last commit. Click one to see its commit.
- **A commit or a stash** opens in the same view, against its first parent, with its message on top. "Changes" goes back to the files on disk.
- **`⌥↑` and `⌥↓`** go from change to change, across files. The arrow beside a file's name folds it.

It reads git again after the agent's tool calls and stays at the line you are reading. Only the rows near the screen are drawn, so a diff of any length scrolls the same; one over 2 MB is cut, and says so. Files over 600,000 characters are shown without colours.

## Branches

The host can branch a session from any of their prompts in the timeline:

- **Branch from here** starts a new session with everything before that prompt.
- **Retry from here** does the same and sends the prompt again in the new branch.

The new session opens at once. A session with branches shows a branch menu in its header with the whole family as a small tree (the session it came from and the branches made from it); pick one to open it. In the sidebar, branches sit under the session they came from. The more menu's "Fork into a new session" copies the whole session.

![The branches menu](images/branches.png)

## Browser

On the computer the session runs on, the preview tool is a browser (`⌘⇧P`). Its tabs are only yours.

- The address field takes a port (`5173`), an address, or words to search for. `⌘T`, `⌘W`, `⌘L`, `⌘R`, `⌘[` and `⌘]` work as in any browser while the browser has the keyboard.
- A tab says who may use it: "you and the agent" for a page of this computer or one the agent opened, "only you" for a site you opened. The agent does not even know of the second kind.
- Your sign-ins on sites are kept. The pages of the work start with none and forget what was entered when the app closes.
- "Show to everyone" shares the page with the session, as described under [Preview](#preview); the shared page is the first tab.
- A page of a server that is not running yet opens by itself when the server starts.
- A right click has the usual menu, with links opening in a new tab. A download asks where to save. When the agent sets off a download, a file choice or printing, nothing opens before you: it is told that it was refused.
- The agent opens pages of this computer without asking. For a site it asks once to read it and again before it does something there.

Files and long code open in tabs in the same way, under Documents.

See [security.md](security.md#the-browser) and [ADR 0065](../../docs/adr/0065-pages-open-in-tabs-the-agent-can-use.md).

## Preview

The preview shows a website running on the host's computer beside the chat, for everyone in the session (`⌘⇧P`).

1. The host starts their dev server and enters its port.
2. Everyone sees the page. The host's own window loads it from `localhost`; guests load it through the address the host hands out on the relay.
3. The page reloads a moment after the agent changes files.
4. Phone, tablet and desktop widths, reload, and open in the browser are in the toolbar. "Change the port" and "Stop sharing" are at the bottom.

![The preview pane](images/preview.png)

See [security.md](security.md#the-preview-frame) for what a previewed page may do.

## Board

The board is a shared whiteboard beside the chat (`⌘⇧B`). Whoever opens it, a person or the agent, opens it for the whole room; anyone can hide it on their own screen, and "Close for everyone" closes it.

![The board pane](images/board.png)

- Tools: select (move and resize), pen, line, arrow, box, circle, text, eraser, and delete a whole mark. Add a picture with the button, or paste or drop one.
- Pen colour and width, undo your last mark (`⌘Z`), delete the selected mark (`Delete`), clear your own marks or, for the host, the whole board.
- Zoom with `⌘` and the scroll wheel or the buttons, pan by scrolling; "Fit" shows everything.
- Everyone's cursor and marks show live.
- **Send to agent** sends the board to the agent as a picture with your prompt, so you can sketch a screen and ask for it.

The board is dark in the dark theme and paper in the light one; marks keep their colour, drawn in a deeper ink on paper.

## Attachments

Drop files or screenshots on the session, paste them, or use the paperclip. They ride along with the next prompt. Pictures go to the model as images (up to 3.75 MB each; a bigger one is shrunk to fit), PDFs go as they are (up to 20 MB), and other files go as text if they read as text (up to 10 MB). Each file is checked before it is sent, and the tray above the message box shows its progress.

## Voice

The microphone in the message box turns speech into text (`⌘⇧V` to start and stop, or hold `⌥` while the box has focus if "Hold ⌥ to talk" is on in Settings, Chat). A level meter shows while it listens; `Esc` cancels.

The app tries, in order:

1. **macOS speech** through a small helper app that ships with Plural. It runs on the Mac and costs nothing. macOS asks for microphone and speech recognition permission the first time.
2. **Whisper** through an OpenAI or Groq API key saved in Settings (or `OPENAI_API_KEY`/`GROQ_API_KEY`), when the helper is missing or cannot hear the language.

It listens in the app's language: English, Russian, Kazakh or Chinese. macOS has no Kazakh recognizer on most Macs, so Kazakh goes to Whisper when there is a key, and otherwise to macOS's Russian recognizer, since most people writing in Kazakh here also speak Russian.

## Usage and budget

The number under the message box is how many tokens the session has used; its fill shows how full the agent's context is. Click it for:

- tokens in, tokens out, and how much the prompt cache served;
- a rough price at API list prices, per model and per sub-agent (known for Claude models; a subscription such as Claude Code's covers the session, so the price is a guide);
- a **budget** for the session, kept on this computer. Plural warns above the message box when the estimate passes it.

![The usage popover](images/usage.png)

When the context reaches 80% and again at 95%, a notice offers the host a one-click **Compact**, which summarises older turns so the agent keeps room to work.

## The panel beside the chat

`⌘I` opens and hides it. Its own tabs are always there:

| Tab | What it shows |
| --- | --- |
| Changes | Git changes, see [Changes](#changes). Only for a session this app hosts |
| People | Who is here, their role, who lends an agent, the link to send, and the room's settings |
| Agent | What the agent can use, each on a page of its own: Skills, Connections (MCP servers, with a store of ready-made connectors and every server in the official MCP registry; servers that sign in with OAuth open the browser), Helpers (see [Sub-agents and helpers](#sub-agents-and-helpers)) and Rules (what it may do without asking) |

The plus opens a tool beside them, in a tab of its own: the [preview](#preview) (`⌘⇧P`), the terminal, the [board](#board) (`⌘⇧B`) and the documents of the session. Close it with its ×; a site or a program goes on, and a green dot on the plus says that something still runs. The same keys open a tool and put it away again.

The trace, a tree of every run's steps and timings, and the session's plugins open from the more menu in the header. What the session spent is in the [usage popover](#usage-and-budget).

## Settings

Settings opens over the app (the sliders icon in the sidebar footer). `/` searches; `Esc` closes.

![Settings, General](images/settings.png)

| Section | What is there |
| --- | --- |
| Learning | Short lessons on the app |
| General | Interface language, alerts, agent sounds, sessions per project in the sidebar, folded projects, asking before deleting |
| Appearance | Light, dark or system; accent colour; wallpaper |
| Chat | Who the agent answers in new sessions, the send key, the crew strip, hold `⌥` to talk, showing agent steps |
| Shortcuts | Other keys for the main shortcuts |
| AI provider | The agent and model new sessions use, installing and signing in to agent apps, API keys, testing a provider |
| Usage and budget | What your sessions spent |
| Connectors | Tools the agent can use (MCP) |
| Chat apps | Telegram and Discord, see [the chat bridge](../../docs/chat-bridge.md) |
| Devices | Controlling this computer from your other devices |
| Account, Plans | Your Plural account and your organizations' plans |
| Privacy | Whether the app counts what is used |
| About | The version and updates, the setup again, reporting a problem |

![A session in the light theme](images/light-session.png)
