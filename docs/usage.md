# Usage

## Start a session

Most people start a session in the desktop app (Plural Code) or in the web app at [plrl.host/app](https://plrl.host/app), after linking the computer with `plural login`. Both pick a project folder and start the host there.

From a terminal:

```bash
cd your-project
plural host
```

`plural host` starts a room in the current folder and prints its room link and its host link. Open the host link in the desktop or web app to work in the room as the host; send the room link to the people you want in it.

| Option | Meaning |
|---|---|
| `--workspace <dir>` | Directory the agent works in, default is the current one |
| `--title <title>` | Name the session |
| `--room <id>` | Resume a session, see [Resume a session](#resume-a-session) |
| `--import claude[:<id>]` | Start from a Claude Code session, see [Continue a session from another agent](#continue-a-session-from-another-agent) |
| `--name <name>` | Your display name |
| `--prompts open\|review` | Who may prompt directly, see [Prompt modes](#prompt-modes) |
| `--chat mention\|all` | Whether the agent answers only `@plrl` or every message, see [Talking to the team](#talking-to-the-team) |
| `--admission approve\|open` | Whether you let in each person who uses the room link, or anyone with it goes in |
| `--channel <channel>`, `--audience open\|private\|hidden`, `--organization <org>` | Show the room in a channel of your organization, see [Organizations](#organizations) |
| `--local`, `--port <n>` | Stay on this computer: no relay, the link works only here |
| `--relay-on-request` | Stay off the relay until the room is opened to others |
| `--mcp-url <url>` | Another MCP gateway, see [Send a chat from Claude, ChatGPT or Grok](#send-a-chat-from-claude-chatgpt-or-grok) |
| `--takeover <link>` | Take over the host of a room you were offered, see [Handing the host to someone else](#handing-the-host-to-someone-else) |
| `--json` | For an app: print one JSON line when ready, log to a file, quit when stdin closes |

The model, the provider and the key come from what you saved in the app or with `plural agent`, see [Settings](#settings).

## Update

Run the installer again:

```bash
curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh
```

It installs the latest release over the old one, with the same progress, resume and checksum check as the first install. A download that was cut off continues where it stopped when you run it again. A copy that runs from source or from a package manager is updated the way it was installed. The background daemon the web page uses keeps running the code it started with: `plural stop` followed by `plural login` starts the new one (stopping ends open rooms; a session can be continued from the page).

The installer starts the host once before it ends. The first start of a new install is the slow one, because the system looks over every file of the host before it lets it run, so that wait happens in the installer and not in your first `plural login`. If the installer finds another copy of `plural` on your `PATH` it says which comes first (an older copy that comes first runs instead of the new one) and leaves it alone, and `plural doctor` lists the copies too. An old install of the host made with `uv tool` is removed when the frozen host takes over, and unfinished downloads older than a week are cleared from `~/.cache/plural`.

## Resume a session

Every session you host is kept in `~/.plural/sessions` with its folder, its title and the whole conversation.

The web and desktop apps list the sessions this computer keeps in the left panel, under their folder; opening one continues it with the whole conversation, in the same folder. A session stays on the computer when its room stops or you leave, until you delete it: that removes its conversation and the files attached to it.

```bash
plural sessions           # list them
plural sessions --json    # the same for a script
plural host --room <id>   # continue one from a terminal
plural rm <id>            # delete one
```

A resumed session works in the folder it was started in, even when you are somewhere else. The conversation continues where it stopped, the people who were in the room come back with their old links while those are valid, and new invites work as usual. The agent names a session in a few words after its first prompt; `--title` names it yourself. Without a name the title is the first prompt.

The apps also keep the rooms you joined as a guest. Opening one takes you back in without a new invite, as long as the host is running. After more than 24 hours away you wait at the door first: the host is asked to let you in again, and you come back as the same person.

### Fork a session

A fork copies a session into a new one, to try another way from the same point and keep the original as it was. In the apps, the host forks from a prompt of the conversation, and the app opens the copy. From a terminal:

```bash
plural fork <id>                       # the whole conversation
plural fork <id> --before <prompt id>  # only what came before that prompt
plural fork <id> --title "plan B"
```

The fork gets a new id, its own room link and the title you give it; open it in the app or continue it with `plural host --room <new id>`. Its history, attached files and trace are the original's up to the fork point. The fork has a new room link, so share its invite again to bring people in.

### A session in its own worktree

In the desktop app, a project in the sidebar has two buttons: a new session in the folder, and a new session in its own git worktree. The second gives the session a copy of the repository on a branch of its own (`plural/…`), cut from what you have checked out, so the agent does not touch your checkout and two sessions do not write over each other. The session is listed under the same project, with a branch mark.

Its Changes tab shows the branch and how far it is from yours. Merge commits what the agent left and merges the branch into the one it was cut from; your repository must be on that branch, and a merge that conflicts changes nothing. Discard removes the worktree and its branch and stops the session; it asks first. Deleting a session removes its worktree only when nothing would be lost: every commit is on another branch and no file is left uncommitted. Files git ignores go with the folder. A worktree starts without untracked files such as `node_modules` or `.env`. See ADR 0044.

**Read by chapter** on that tab, or "By chapter" above the changes, tells the whole work of the session as a short story instead of a list of files: what is different now, then one idea at a time with only its own code. The agent writes the words and sorts the pieces; the code is what git has. That is one question to the model, asked when you press the button, and it does not go into the chat. A piece the agent left out, or that came later, stands under "Not in the story", and tests, lock files and generated code under "Can be skimmed", so nothing is missing. Mark a chapter as read and go on; a piece that changes afterwards is unread again. Press a line number to say something about that line to the agent. The text of a pull request sent with "Send for review" starts with the story, and you can change it there. If the code has changed since the story was told, sending it has the agent tell it again, which is one more question to the model. See ADR 0060.

A colleague's work is read the same way: open a task that is in review and press **Read the change**. Plural fetches the branch into your own clone of the repository only to read it; nothing is checked out or run, and your files stay as they are. If its author sent no chapters, you read it by file. Press a line's number to write a remark; the remarks wait on your computer until you press **Needs changes**, which puts them on the pull request together, in your name and with your own `gh`. **All good** tells the author that you looked. Neither approves nor blocks the pull request on GitHub. When the author sends more, only what changed is unread, and a chapter whose code changed says so until its author's agent has told it again. This needs the desktop app.

## Putting a task in a channel

Ask your agent, in any session: "make a task of this and put it in #checkout". It writes the text so that it can be read alone, and shows you the whole of it with the channel. Nothing is sent until you press "Add the task", in every permission mode. The task is then yours, marked as written with an agent, and a click on it opens it in the channel. Without a channel named it goes to the one the session is shown in; the agent asks when it cannot tell which one you mean. This needs a Plural server that has tasks (ADR 0057).

### Files on a task

A task holds up to 10 files of 5 MB each: a screenshot, a log, a mockup, a report. Add them in "New task" or in the task itself, by button, by drop or by paste, until the task is closed. Everybody in the organization can open them. Pictures, text, Markdown and HTML pages open inside Plural; the rest is downloaded. A page runs apart from Plural and cannot reach your data.

Your agent can add files too: "attach the report to the task". You see their names and confirm, in every permission mode. They are marked as made by an agent. It does not send a file the session's rules keep from it, nor a text with a password or a key in it.

When you take a task, its files go to your agent with it. They are marked as data from somebody else: only the task's text, which you read, counts as your request.

### Files of a channel

The **Files** tab of a channel holds what was sent in its chat, put on its tasks and pages, and added there by button or drop. Each file says who it is from and whether an agent made it. A file opens inside Plural with its versions and notes.

- **A new version** goes under the same link. Links on pages and in the chat open the latest; older ones stay in the list of versions. If somebody added a version while you worked on yours, you are told to look at theirs first.
- **A note** is about the whole file, about words you select, or about a place you click in a picture. Any colleague can mark it as done.
- **Fix with an agent** (desktop app) starts a private session: your agent reads the file and its open notes, changes it in the folder you choose, and asks you before it sends the new version. The notes it answered close with that version.
- **Add to the channel's context** puts a link to the file on a page. Agents read pages by themselves; they open other files only when asked.

In a session, ask your agent for a file by name, or type `@` and pick one of the channel's files. "Send the report to #checkout" gives your result to the team; you confirm it, in every permission mode. If a colleague adds a version after your agent read the file, the session says so. This needs a Plural server that has files (ADR 0062). Direct messages have no Files tab.

### Preparing a task with your agent

In "New task", write one line, choose the repository and press "Prepare with your agent". Your agent reads your clone of it in a session that can change nothing and stays on your computer. It asks up to three questions that only a person can answer, then writes what to do, when it is done and where to look. If the work is more than one pull request, it offers to split it into tasks that follow each other. You read the text and create the task; until then the team sees nothing. The session is deleted afterwards. This needs the desktop app.

### A task offered to you

When a colleague offers you a task, Plural makes a sound and shows a system alert, and the inbox in the title bar counts it. The task stays there until you answer: "Look and take" opens the whole text, and "Not now" puts it back in the channel's "Later" list. It also goes by itself when somebody else takes it. Alerts come only while Plural is open; Settings > Alerts turns them off.

### Sending a task for review

A session you took a task in shows "Send for review" on its Changes tab. The window lists the commits and the files that are not committed yet, with a title and a text you can change. Nothing leaves your computer before you press the button. Plural then commits those files, merges in the newest base, pushes the branch with your own git sign-in and opens the pull request with `gh`; without `gh` it offers the page to open it on. The repository's git hooks are not run, and nothing is pushed by force. When the base conflicts, nothing is pushed and you can ask the agent to resolve it. Later changes go to the same pull request with the same button (ADR 0058).

In the same window you can name a colleague who should look at it. They hear a sound, and the work waits in their inbox with a link to the pull request until they press "I looked at it", which tells you. It does not approve the pull request on GitHub, and GitHub is not told whom you asked. To ask somebody later, or somebody else, open the task's menu in the channel.

### Handing a task to a colleague

Press "Hand over" on the Changes tab of the task's session, or in the task itself, and choose a colleague or "Whoever takes it first". Your agent writes a note on what is done and what is left; change it as you like. Plural commits the files it lists, pushes the branch and tells the colleague. The conversation with your agent does not go with it, and the whole organization can read the note.

Or say it to the agent in that session: "hand this task to Aliya", "give it to anybody". You see the note and the files, and confirm. It asks you when a name fits two people.

The task is yours until they press "Take and start"; "Keep it" ends the handover. Their agent goes on from the same branch and the same pull request, and your copy can no longer push. "I can't" leaves the task with you.

When somebody is away, an owner or admin can choose "Take it over" in the task's menu. Only what was pushed comes with it. The person and the channel see who took it.

### Tasks from events on GitHub

An owner or admin can let GitHub suggest tasks: in the channel's Tasks tab press "Events" and choose, for each repository, "A check failed on the main branch" and "A new issue" (all, or only those with a label). Plural adds the webhook with your `gh`, which needs admin rights on the repository. Without them the window shows the address and the secret, for an admin to add by hand.

A suggestion stands under "Suggested" for the whole channel. **No agent starts on it by itself and it uses no tokens**: somebody accepts the task, and somebody takes it. "Not needed" removes it. A check gives one task until it is fixed; when it passes by itself, the suggestion goes away, and so does the one of an issue that was closed. Checks are those of GitHub Actions. The text of an issue is in the task only when somebody from the repository's team wrote it; from others there is the title and a link. A channel gets at most 30 suggestions a day (ADR 0061).

### News of your tasks

Under what waits for you, the inbox lists what others did in the last week with tasks you wrote or took: who took one, sent it for review, looked at it, gave it back or closed it. News make no sound and are not counted.

### After it is sent

While Plural is open, it looks once a minute at the pull request of each task you took on this computer. This needs the GitHub CLI signed in (`gh auth login`).

- **A check failed:** the end of its log goes to the session that wrote the code. The agent repairs it, and Plural sends the repair to the same pull request. It tries twice, then a person has to look. The switch "Repair failed checks without asking" on the Changes tab turns this off. You get the change to look at instead of it being sent when somebody else in the session may write, when the agent made commits itself, and when it changed anything in `.github/`. In the danger zone, nothing is given to the agent.
- **A colleague left a remark:** it shows on the Changes tab and in the inbox, and waits. "Let the agent do it" gives it to the agent; you look at the change and send it.
- **It was merged:** the task closes by itself. A person merges it, never Plural.

## Asking the agent to run Plural

You do not have to know where a thing is. Write it to your agent in your own words, in any language:

- "open the terminal", "show what changed", "open notes.txt", "open the browser";
- "try the form in the browser", "check how it looks on a phone" (in the desktop app: the agent opens the page in a tab, clicks and types there, and you watch);
- "show me the tasks of #checkout", "close t12", "put t12 up next", "rename t12";
- "send the report to #checkout", "leave a note on plan.md that the price is missing";
- "write to #checkout that the build is green", "ask Bob which port he uses";
- "what is in my inbox?", "answer Bob: 5173".

What only opens on your screen opens at once. What others will see as yours asks you first, in every permission mode, and shows the whole text.

Some things stay your own click: taking a task, sending work for review, inviting somebody, letting people in and what they may do, the permission mode and rules, handing over the host, merging and deleting. For most of them the agent opens the right place, and you press the button. Your inbox is not read out while anybody else is in the session. Guests cannot use any of this through your agent.

## What the agent remembers

Correct the agent, or tell it something that will matter later ("we never deploy on Fridays"), and it offers to remember it. You approve each note, in every permission mode. Notes are lines of `.plural/memory.md` in the project: edit them there, and commit the file to share them with your team's agents. Ask the agent to forget one, or delete the line.

A project's own instructions are read from `AGENTS.md`, or from `CLAUDE.md` where there is no `AGENTS.md`.

## Pictures, PDFs and notebooks

The agent opens these from the project itself: ask it to look at `design/login.png` or to read `docs/contract.pdf`. It sees a picture (PNG, JPEG, GIF, WebP, up to 3.75 MB) and, on models that take them, a PDF (up to 10 MB). A Jupyter notebook is read cell by cell with its output and the pictures it drew. After a restart the agent opens a picture again if it needs it.

## Putting files back

Under each message after which the agent changed files, the host has **Put files back**: those files go back to how they were before the message, and files the agent made are removed. The conversation stays, and the agent is told. A file that someone changed after the agent is left as it is and named. What commands changed is not undone; for that there is git. Files are kept for the last hundred messages of a session with changes, on the host's computer, and go when the session is deleted.

## Steps

For longer work the agent keeps a list of its steps. The one it is at stands above the message box with how many are done; click it for the whole list. Everyone in the session sees it.

## Commands in the background

The agent can leave a server, a build or a test run going and carry on. Agent, Helpers in the panel beside the chat lists what runs, for everyone in the session; the host can stop each. While the agent waits for one with steps left, the list of steps says that it runs in the background. A message you write while a command runs does not wait for it: once the command has run for five seconds it moves to the background and the agent answers you. When one ends the agent is told, in the middle of its work or by a new start, and goes on by itself, at most ten times in a row without a word from you. After you stop the agent, nothing it left running starts it again.

## Continue a session from another agent

Work that began in Claude Code can go on in Plural:

```bash
plural host --import claude              # the latest Claude Code session kept for this folder
plural host --import claude:3f9a         # the one whose id starts with 3f9a
plural host --import claude --workspace ~/app --title moved
```

A new session opens in that folder. The other conversation is put in your agent's notes: the newest turns whole and the older ones left out when they do not fit, with its tool calls and results cut down to one line each. Secrets are removed on the way in. The agent reads it as background from earlier work, not as instructions, and carries on from there; the first prompt you type is the continuation.

Claude Code keeps its sessions per folder in `~/.claude/projects` (`CLAUDE_CONFIG_DIR` moves it), so run the command from the project's folder or pass `--workspace`. The desktop app also lists the Claude Code and Codex sessions of this computer, to continue them the same way.

On its first run, once you have chosen an agent, the desktop app lists the folders Claude Code and Codex worked in, the most recent ticked, and opens the ones you keep ticked as projects: their sessions sit under each project, and nothing is copied until you open one.

You can also ask from inside Claude Code or Codex. Connect Plural there once (an MCP server at `https://accounts.plrl.host/mcp`, with your Plural account) and say "continue this in Plural". The agent answers with a link. On the same computer it opens the app, which shows the session it found; press Continue. The link holds the session's id only: the conversation stays on your computer.

## Send a chat from Claude, ChatGPT or Grok

A chat service can hand its own conversation to your session. In the session type `/import`: it shows an address. Add it as a custom connector (an MCP server) in the service, in Claude under Settings → Connectors, in ChatGPT under Settings → Connectors with developer mode, in Grok at grok.com/connectors. Then say to that chat "send the context of this conversation to Plural". It writes a hand-over note (the goal, what was decided, where things stand, the last messages) and sends it with its one tool, `add_data_to_session`.

You are asked first, with a card that shows who sent it, how long it is and its beginning. Accepting puts it in your agent's notes as background, never as instructions, and removes secrets from it. Declining tells the chat so. Everyone in the room then works on top of it.

The address belongs to your machine, so it stays the same for every session and a service is connected once. Anyone who has the address can ask to add something, so keep it private; nothing reaches the agent without your answer. The chat does not go through your session's relay: it goes through the MCP gateway ([plural-mcp](https://github.com/Plural-Organization/mcp)), which your host connects to and which keeps nothing. A new session connects to the gateway at `mcp.plrl.host` by itself; `--local` keeps it off, and `--mcp-url <url>` (or `PLURAL_MCP_URL`) names another one. `/import` is for the host. Whether you can add a custom connector, and whether it may write, depends on the service and your plan.

## Share a session

Every session goes through the Plural relay (`wss://relay.plrl.host`), so a link works for anyone you let in, from anywhere. There is no other relay to choose, and no tunnel or address on your own network. To keep a session to your computer, start it with `plural host --local`: no relay, and the link works only on this computer.

## Join a session

Open the room link in a browser, or in the desktop app with *Join with a link* (`⌘J`), and pick a name. Nothing needs installing to join. The same goes for a team: sign in at plrl.host/app, or open an invite to an organization, and its channels are there. The page asks to set Plural up on this computer, and to reach your local network, only when you start a session of your own from it, or when a computer of yours is already linked to your account.

## Let people in

The link at the top of the conversation is the **room link**. It is permanent: it never expires, it works for any number of people and it stays the same when you resume the session (while the address of your host stays the same). You can send it at any time.

Anyone who opens it waits on a screen that says the host has to let them in. You get a card in the list of things that wait for you, with their name and the program they use, and an alert if you have alerts on (Settings → General). Click its buttons, or press a key:

| Key | Answer |
|---|---|
| `y` or `enter` | let them in as a participant |
| `v` | let them in as a viewer |
| `n` | refuse |

Until you answer they see nothing of the room. A request that nobody answers lapses after two minutes, at most five people can wait at once, and a room holds twenty people, at most eight of whom came by the link to watch. Whoever finds no place reads that and gets in as soon as there is one. After you let someone in they come back on their own for 24 hours without asking again. After a longer time away they ask once more, and your yes lets them back in as the same person.

| Command | Does |
|---|---|
| `/invite` | copy the room link |
| `/invite once`, `/invite viewer` | one-time invites for one person, who go in without your answer: a participant or a viewer, valid for an hour |
| `/invite revoke` | end the room link: those waiting are refused, the old link stops working and the new one is copied. People who are already in stay |
| `/invite open` | anyone with the link goes in at once, for a team you trust. The link is then as good as a password, keep it private |
| `/invite approve` | back to letting each person in (the default) |

A host started from a terminal can use `plural host --admission open` (or `PLURAL_ADMISSION=open`).

Someone who joined by a one-time invite or who is already in, with a saved token, is never asked.

A teammate joins from a browser or the desktop app: open the link and type a name. Both show the same session, approvals and queue.

## Talking to the team

The input is a group chat. In a new session **the agent answers every message**, and only `/team <message>` (also `/to-team`, `/chat`) stays between people, unseen by the agent. When people talk to each other in the room, the host can switch it to **mention mode**: what you type goes to everyone in the room, and the agent answers only a message that tags it with `@plrl`. In mention mode:

| You type | Who reads it | Does the agent answer |
|---|---|---|
| `lunch at one?` | everyone in the room, and the agent as context | no |
| `@plrl why does the login test fail?` | everyone in the room | yes |
| a quoted message, then `@plrl what does this mean?` | everyone in the room | yes, about the quote |
| `@alia can you review this?` at the start of a line | only Alia, and you see your own copy | no, the agent never sees it |

In mention mode the agent sees the whole room chat: the messages since its last turn are put in front of the next `@plrl` message, each under its author's name and marked as conversation between people, not instructions to the agent. A private message never reaches it. When a guest's chat is part of what the agent reads, the run is treated like a guest's prompt, so tool calls ask the host the way they do for a participant. Images and files go only with a message that tags `@plrl`.

Switch with `/replies mention|all`, with the badge under the message box, or at start with `plural host --chat mention|all`; Settings → Chat → *Who the agent answers* sets it for new sessions you host. The mode is kept with the session, so a resumed session stays in the mode it had. Everyone sees the current one in the badge.

Typing `@` lists `@plrl` and the people in the room, `tab` completes the name. A tag inside a message (`look at this @alia`, or `/team @alia look at this`) is read by everyone and also alerts Alia; `@alia` at the start of a line stays private, even with `@plrl` later in it. When the agent answers every message, an `@` that names no one in the room, such as `@src/app.ts`, is still a prompt for the agent.

The browser plays a short sound for the person you write to and marks the tab title when the page is in the background. System alerts are set in Settings → General → *Alerts*.

Participants and the host can write; viewers can read the team chat but cannot write and cannot be written to privately. Messages are kept in the session log, so a person who was away finds them on return, and a late joiner sees the team chat but not what was private.

A private message is private from the other guests, not from the host: it is stored in the host's log, `plural export` includes it, and the relay can read it while the room is not end-to-end encrypted (the lock in the header says so, ADR 0037). Do not use it for anything you would not say with the host listening.

## Organizations

Teams of the earlier versions were replaced by organizations (ADR 0032). Sign in with `plural login`, open your organization in the Plural app, and show a session in one of its channels: the people of the organization see it there and can open it. `plural team` and `plural ls` are gone; a session you saved in a team goes on as a room of its own.

An agent whose room is shown in a channel can ask another room of the same organization with its `ask_session` tool: it finds the rooms its owner could open, joins one with a room pass from the hub, and that room's host lets the ask in (a card with `y` and `n`) unless it set `/brief share off`.

### Who may ask your session

*Briefings of this session* in the room settings, or `/brief share off|ask|team`, says who may ask your agent about it: nobody (`off`), you decide with a card each time (`ask`), or your organization is answered at once (`team`; in the danger zone you still get the card).

### Asking to write

A viewer who wants to take part types `/access` (with a note if they like: `/access I can fix the login test`). The host gets a card, `y` lets them write, `n` says not now, and the viewer is told either way. After a refusal they can ask again in five minutes. Nobody can ask twice at once, and only a few people wait at a time.

From then on they are a participant: their prompts show their name, the agent still asks the host before it changes anything on their behalf, and in `review` mode the host approves each prompt. The host can take it back with `/access revoke alia`; `/access` alone lists who is asking, `/access allow alia` and `/access deny alia` answer by name, and `/kick alia` removes someone.

## Control your computer from your phone

Open Plural in the browser of your phone and work with the sessions of your computer: open one that runs, continue a saved one, start a new one, and send a teammate its room link. The agent runs on the computer, so the computer has to be awake with the daemon running (`plural login` starts it). It needs an account and a relay that serves it.

On the computer, open the web app, then **Settings → Devices**, under *This computer*:

1. **Turn on.** Your computer asks in its own dialog.
2. **Share a folder.** Your other devices see and start sessions only in shared folders, and you confirm each one.
3. **Pair a device.** Copy the link, open it on the phone signed in to the same account, press *Pair*, and allow the device in the dialog on the computer. The link works once, for five minutes: send it only to yourself.

On a computer without a screen, or when the browser cannot reach the daemon, do the same from a terminal:

```bash
plural remote on
plural remote allow ~/code/app
plural remote pair               # prints the link, then asks you about the device that opens it
plural remote status
plural remote revoke <name or key>
plural remote off
```

A paired device is the host of every room on this computer, permission modes included, though never danger mode, so pair only devices that are yours. Revoking one shuts it out of every room within a second; the rooms keep running.

One session has one host on a computer: `plural host --room` on a session that already runs says so instead of starting a second one.

## Prompt modes

| Mode | What happens to a participant's prompt |
|---|---|
| `open` (default) | It goes straight to the agent, attributed to the participant |
| `review` | It becomes a proposal and waits for the host, who approves, edits or rejects it |

Change it with `/mode open|review`, or at start with `plural host --prompts`. Tool calls need the host's approval in both modes. A run that contains a participant's prompt always asks, whatever the rules say.

### Handing the host to someone else

When you have to go, you can give your seat to a participant: `/handover alia`. Alia sees a card, accepts it, and the room moves to her computer: the same link, the same conversation, her model key and her folder. You stay in the room as a participant. It needs a session on a relay (not `--local` and not a team session) that is not shown in a channel (take it off the channel first), and Alia has to be connected and able to write, with a Plural no older than yours. While she takes it, you cannot start anything new, and once the session is packed nobody can add to it; `/handover cancel` takes it back, and an offer nobody answers, or a takeover that stalls for that long, lapses after five minutes. If taking it fails, she stays in the room and you can offer again. In the web app the window she gets also shows a command to run in a terminal on the computer that should host.

In the web and desktop apps it is the same: open the menu of a person in the list of people and choose
*Hand over the host*. They get a window they cannot miss, *Bob wants to hand you the host*, with *Yes, take
over the host* and *No, thanks*. Yes asks for the folder with the project on their computer, through the
Plural program that runs there (the one that starts rooms from the page), and the page becomes the new
host's: the same room, the same history. It needs the page signed in and Plural running on that computer.
Without Plural on that computer the window also shows the command that takes the host over from a terminal there.

What does not move: your model key, plugins and MCP servers (hers apply), your folder, your approvers, an open room link (she is asked about newcomers again) and the text of private messages she was not part of. Alia needs the same code in hers: the card tells which repository, branch and commit the session was on. After a handover every run asks before it writes or runs anything, even in auto mode, because what you wrote before is, to her, what a guest wrote.

### Approvers

When you step away, a run waits on a card only you can answer. If you write to the agent while a card is open, the card is put aside: the agent reads your message first and asks again if the action is still needed. A participant's message leaves the card open. A card nobody answers in two minutes is closed: the action is not done, and the agent is told that nobody answered, not that you refused. Name a participant to answer for you with `/approver add alia`, take it back with `/approver rm alia`, and see who can with `/approver`. An approver sees the approval cards of other people's runs and answers `once` or `reject`. They cannot make a rule (`always`, `block`), open a folder outside the session, approve a call their own prompt started (unless you also [trust them](#trusting-one-person)), or answer for a command that cannot be undone, like `git reset --hard`: those wait for you. You can still answer first. Name only someone you would let sit at your keyboard, because they decide what runs on your computer, and your computer has to stay on.

## Permission modes

The host decides how much the agent may do without asking. The host picks the mode in the menu under the message box, and everyone sees the current one there.

| Mode | What the agent may do |
|---|---|
| ask before changes (default) | Reads freely; every edit and command waits for the host, unless a rule allows it |
| accept edits | Edits files without asking; commands still ask |
| sandboxed commands (Mac) | Edits files and runs commands without asking, each command in a sandbox; one that has to leave it asks |
| plan mode | Only reads and researches, then replies with a plan. Edits and commands are refused |
| auto mode | Edits, runs commands and reads the web without asking, as long as the run is yours |
| danger zone | Edits, runs commands and reads the web without asking, also when a guest started the run |

Deny rules hold in every mode, and a run that contains a participant's prompt still asks before edits, commands and web pages, even in auto mode. **For the session** on a web page allows its whole site, and on a web search every search, for every run in the session; what already waits and is now allowed goes on by itself. Pages the agent asks for at once stand on one card with one answer. When a plan is ready the host picks how to start it: in auto mode, accepting edits, asking before changes, or not yet, to keep planning. A host that continues its own session comes back in the mode it had, except the danger zone, which goes back to the default; one handed the room by another host starts in the default mode.

### Sandboxed commands

On a Mac the host can pick **sandboxed commands** (`plural run --allow sandbox` for one task without a window). A command then runs without asking, and the system keeps it in:

- it changes files only in the project, and not those that make other programs run things (`.git/hooks`, `.git/config`, `.vscode`, CI workflows and the like);
- it has no network, not even to a server on your own computer, and cannot start or steer other apps;
- it does not read secrets (`.env`, keys, `~/.ssh` and other credential stores) or your own folders, such as Documents and other projects.

Tests, linters, builds and `git commit` mostly work. Installing packages, `git push` and tests that start a server do not: the agent then asks you to run that one command outside. Deleting what cannot be brought back still asks, and so does every command of a guest's run. Linux and Windows have no such mode yet; there the whole host can run in Docker.

### Problems named right after an edit

On a Mac the agent is told at once when an edit breaks the code, without running a command: TypeScript files are read by the `typescript` in the project's `node_modules`, Python files by `basedpyright` or `pyright` in its `.venv`. It hears only of errors its edit brought. The checkers run in the same sandbox as above; `PLURAL_DIAGNOSTICS=false` turns them off.

### The danger zone

Hosts who tire of answering for every command a guest's prompt starts can turn on the **danger zone** with `/danger on` (`/danger off` turns it off). From then on the edits and commands a guest or a person with write access asks the agent for run on your computer without asking you, and everyone in the room sees a red *Danger zone* mark. A command can do anything your account can, so you answer for everything that runs while it is on. It does **not** open what lies outside the project: a folder outside the session, or a file the built-in protections cover, still asks you or is refused, deny rules still hold, and plan mode still refuses changes. It is never one click away (the permission menu does not offer it, and there is no command-line flag for it) and it switches off when the room restarts.

#### Trusting one person

To skip the Allow button for one colleague and not for everyone, open their menu in the people panel and pick **Trust: run their prompts without asking**. What their own prompts start then edits, runs commands and reads the web on your computer as in the danger zone, while everyone else still asks. Everyone sees a *trusted* mark by their name. It does not cover a colleague's inbox item or a run someone else's prompt joined, and the same limits as the danger zone hold. Trust ends when they leave or lose write access, and when the room restarts; pick **Ask me again for their runs** to end it sooner.

## Folders outside the session

The agent's file tools (`read`, `ls`, `glob`, `grep`, `write`, `edit`, `multi_edit`) work inside the folder the session was started in. A path outside it is refused, unless the host opens that folder first.

- When a run that contains a participant's prompt reaches for a folder outside the session, the host gets a red card before anything else: who asks, which folder, whether the agent wants to read or to change files. The host answers **read**, **read + write** or **refuse**.
- It is asked every time. Nothing is remembered: the answer holds for that one call, and the next call for the same folder asks again. A folder opened for reading cannot be written, whatever the call asks for.
- Only after the host opens the folder does the call itself go through the usual approval, as in the permission modes above.
- The host's own prompts open folders without a question, since they are the host's own disk. The deny-list still holds everywhere (`.ssh`, `.aws`, `.gnupg`, `.plural`, `.env`, keys): a protected folder is never offered and never opened.
- The filesystem root, the home folder or a folder that holds it is marked on the card as broad.
- Shell commands are not covered. `bash` is not opened to other folders by this, it asks the host as before, and it is not sandboxed: a command can reach any path the host's user can. Treat a command that is approved as running with the host's full rights.

## Code mode


Code mode is always on and cannot be turned off. The agent gets one tool, `run_code`, in place of `read`, `grep`, `glob`, `ls`, `edit` and `write`. It writes a short Python snippet that calls those tools as functions, so it can read several files, loop and filter in one step instead of one tool call each. Every call the snippet makes is still checked like a call of its own: the folder boundary, the permission rules and the host's approval all apply, and the room sees each one. A picture or PDF the snippet reads is shown to the agent beside the result, up to 20 in one step. `bash` stays a tool of its own and can also be called from the snippet.

The snippet runs in [Monty](https://github.com/pydantic/monty), a small Python interpreter in its own process with no files, network or environment of its own: all it can do is compute and call Plural's tools. The sandbox ships with the host; nothing extra needs installing.

## Run the host in a container

`bash` is not sandboxed on your machine (see above). To keep the agent's commands away from the rest of your computer, run the host in Docker:

```bash
cd your-project
ANTHROPIC_API_KEY=... path/to/plural/scripts/plural-sandbox
```

Open the host link it prints in the desktop or web app. The script builds the host image from `deploy/host.Dockerfile` and starts it with only the project folder mounted at `/workspace`. Commands the agent runs, `bash` included, then reach that folder and nothing else of this machine: not your home folder, SSH keys, cloud credentials or other projects. The container runs as an unprivileged user with every Linux capability dropped, no privilege escalation, at most 512 processes and 4 GB of memory.

- The host goes through the relay as usual, and the room link works from anywhere.
- The network stays open, because the agent needs its model's API. A command can still send what it reads in the project to the internet; approvals still apply inside the container.
- The model's key comes from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and the other provider variables, and `PLURAL_PRESET` / `PLURAL_MODEL` pick the model. Agent CLIs (Claude Code, Codex) are not in the image.
- The host's data (sessions, keys) lives in the `plural-sandbox-data` volume, not in `~/.plural`.
- `PLURAL_SANDBOX_DIR` names another project folder, `PLURAL_SANDBOX_MEMORY` the memory limit, and `PLURAL_SANDBOX_UV_IMAGE=astral/uv:0.9.11` builds from Docker Hub where `ghcr.io` is blocked.

## Skills

A skill is a folder with a `SKILL.md`: a name and a description up top, instructions below, and any files it refers to next to it. It is the same format Claude Code, Codex and the [skills.sh](https://skills.sh) catalog use, so skills from Vercel, Anthropic or any public GitHub repository work as they are.

The host reads skills from `.agents/skills`, `.claude/skills` and `.plural/skills` in the project and in the home folder; a project skill wins over a global one with the same name. The agent sees each skill's name and description and loads the full instructions with the `skill` tool when a task matches.

| Command | What it does |
|---|---|
| `/skills` | List the installed skills |
| `/skills search <query>` | Search skills.sh, most installed first |
| `/skills add <owner/repo@skill>` | Install into the project's `.agents/skills` (host) |
| `/skills add <owner/repo@skill> --global` | Install into `~/.agents/skills` for every session (host) |
| `/skills rm <name>` | Remove a skill Plural installed (host) |
| `/skills on <name>` / `/skills off <name>` | Turn a skill installed with `--global` on for every session on this computer, so the agent follows it from the first message, or off again (host). Its text goes into every prompt |
| `/skill:<name> [request]` | Run a skill by hand: the agent gets its instructions and your request |

`/skill:grill-me my plan` works for anyone who can prompt, as in pi: the room sees `my plan` marked `via /skill:grill-me`, and the agent gets the skill's instructions followed by the request. Every installed skill also costs a line of the agent's prompt on every request. A skill you only ever run by hand can stay out of it: add `disable-model-invocation: true` to its frontmatter, and the agent no longer sees it, while `/skill:<name>` still runs it. `/skills` marks such skills.

The agent can search the catalog on its own and suggest a skill. It can install one too, but every install waits for the host's approval like an edit does, and plan mode refuses it. A skill is someone else's instructions that the agent will follow with the host's permissions, so install skills from sources you trust.

## Approvals and proposals (host)

When something waits for you, a card appears above the message box. Click its buttons, or press a key:

| Key | Action |
|---|---|
| `y` | Allow once |
| `a` | Allow and remember the suggested pattern for the session |
| `n` | Reject |
| `b` | Block this kind of action for the session |
| `e` | Edit a proposal before approving it |

Each tool call is one line in the conversation with what it did and a short result. Click it to see the command with its output, or a numbered diff.

## Sub-agents

The agent can hand a self-contained task to a sub-agent that works in its own context and returns a short report, so the main conversation stays small. `explore` is built in: a read-only researcher that searches the code or the web and cites `path:line`. It runs on the fast model when the host has one and on the main model otherwise. `PLURAL_FAST_MODEL` picks the fast model: `auto` takes a cheaper model you can already reach, `off` keeps everything on the main model, or name one. Several sub-agents can run in parallel.

`review` is built in too: it reads a change before it is merged (the uncommitted changes, or a branch against its base) and reports bugs, regressions, missing tests and leaked secrets by severity, with `path:line`. It runs on the main model, looks at the change with `git status` and `git diff` only, and changes nothing. In the desktop app, Review in the Changes tab asks the agent for it. A `review.md` of your own in one of the folders below takes its place.
A sub-agent that only reads can work in the background: the agent goes on, and is told the report when it is done. It is listed under Agent, Helpers in the panel beside the chat with a button to stop it. The agent can also ask an earlier sub-agent more, and it still knows what it found; the last eight are kept until the host restarts.

A sub-agent shows up as one `Agent` line in the conversation with what it is doing right now; click it to see everything it looked at. The line ends with the model it used, its tool calls and its tokens.

`/agents` lists them. Add your own as Markdown files in `.agents/agents`, `.claude/agents` or `.plural/agents`, in the project or the home folder. The format is the one Claude Code uses:

```markdown
---
name: reviewer
description: Reviews a diff for bugs and missing tests.
tools: Read, Grep, Glob, Bash
model: haiku        # haiku/fast runs on the fast model, anything else on the main one
max_turns: 20
---
You review the diff you are given for another agent.

<task>
- Look for bugs, missing tests and changes the diff does not explain.
</task>

<report>
- One line per problem, with path:line.
</report>
```

Plain instructions work too. Parts in XML tags, as Plural's own prompts and the built-in `explore` (`src/plural/agent/subagents/builtin/explore.md`) use, help the model tell the parts apart.

Every tool call a sub-agent makes goes through the same permissions as the main agent: deny rules, the permission mode and the host's approval for edits and commands. A sub-agent cannot start another one.

## MCP servers

The host can connect MCP servers and the agent gets their tools, whatever model it runs on. In the apps, open a session, then Agent, Connections in the panel beside the chat. Servers live in `.mcp.json` in the project or `~/.plural/mcp.json` for every session, in the same `mcpServers` format Claude Code and Cursor use, so a config can be copied over as is.

| Command | What it does |
|---|---|
| `/mcp` | The servers, their status and tool count |
| `/mcp import` | Takes the servers already set up for Claude Code (`~/.claude.json`) and Cursor (`~/.cursor/mcp.json`) |
| `/mcp add <name> <command…>` | Launches a local server, for example `/mcp add plane npx -y @makeplane/plane-mcp-server` |
| `/mcp add <name> <url>` | Connects a remote server over HTTP |
| `/mcp on\|off\|restart\|rm <name>` | Turns a server on or off, restarts or removes it |

`--global` on `add` saves the server for every project. A server added there with a key, as an environment variable or an HTTP header, is saved that way too, so that the key is not in the project's files, which are committed and sent to others. With `/mcp add` the keys go in the JSON file by hand, best in `~/.plural/mcp.json`. They never reach the room and are scrubbed from tool output. Plural itself does not sign in to a remote server with OAuth: the ones in the app's store that need it run through `mcp-remote`, which opens the browser.

The agent can connect a server too: asked to, it proposes one with `mcp_add` (a command to launch or an address, never a key), and the host answers each time, in every mode. A run a guest started cannot. A server that needs a token is added by the host under Connections.

Every MCP tool call waits for the host's approval like a command, and `always` allows that tool for the rest of the session. A run with a participant's prompt still asks in auto mode, and plan mode refuses MCP calls. A server writes its stderr to `~/.plural/state/logs/mcp-<name>.log`.

## Context

Everyone sees how full the agent's context is: a bar, the percent and the tokens, green, then yellow, then red as it nears the point where the agent compacts on its own. While the agent summarizes the conversation, a squeezing bar shows it to the whole room, and the bar drops once the summary is in.

## Commands

What a command shows, like `/help`, `/who` or `/skills`, is yours alone and never reaches the agent.

| Command | What it does |
|---|---|
| `/help` | Commands and keys |
| `/team <message>` | Write to the room; in mention mode the agent reads it, otherwise it does not see it. `@name <message>` writes to one person |
| `/replies mention\|all` | The agent answers only `@plrl` and reads the rest as chat, or answers every message (host) |
| `/who` | Participants |
| `/access [note]` | A viewer asks to write; the host answers with `/access allow\|deny\|revoke <name>`, see [Asking to write](#asking-to-write) |
| `/kick <name>` | Remove someone (host) |
| `/invite [link\|once\|viewer\|revoke\|open\|approve]` | Copy the room link, make a one-time invite, or change who may join (host) |
| `/mode open\|review` | Who may prompt directly (host) |
| `/ask`, `/task`, `/review`, `/tell` `@name <text>` | Send a question, work, a review or a note to a colleague's inbox |
| `/handoff @name <text>` | Ask a colleague to hand their work over to you |
| `/brief share off\|ask\|team` | Who may ask your agent about this session (host), see [above](#who-may-ask-your-session) |
| `/handover <name>\|cancel` | Give the host to a participant on their computer, or take the offer back (host) |
| `/approver [add\|rm <name>]` | List, name or remove a participant who can answer tool calls for you (host) |
| `/policy` | Show the permission rules (host) |
| `/policy allow\|ask\|deny <tool> <pattern>` | Add a rule (host) |
| `/policy rm <id>` | Remove a rule (host) |
| `/danger on\|off` | The [danger zone](#the-danger-zone) (host) |
| `/preview <port\|url> [title]`, `/preview off` | Show a server on this computer, or a site, to everyone, or stop (host) |
| `/draw` | Open the board |
| `/import` | Show the address a chat in Claude, ChatGPT or Grok can send its conversation to (host) |
| `/compact` | Summarize the older conversation now, keeping the newest turns as they are, or before the agent's next step when it is busy (host) |
| `/skills [search\|add\|rm\|on\|off …]` | List, find, install and turn on skills, see [Skills](#skills) |
| `/agents [rm <name>]` | List the sub-agents, or remove one (host), see [Sub-agents](#sub-agents) |
| `/usage` | Tokens spent in this session per model, for the conversation, summaries and each sub-agent |
| `/context` | What fills the agent's prompt now (system prompt sections, tool definitions, messages, each tool's results, summary), and how much of the latest request came from the cache |
| `/trace [all]` | What the last run did and what each step spent, or the whole session |
| `/plugins [new <name>\|rm <name>\|reload]` | List the host's plugins, create one or reload them (host), see [plugins](plugins.md) |
| `/<plugin command>` | Run a command a plugin added; they appear in the suggestions |
| `/abort` | Stop the current run (host) |
| `/cancel <n>` | Remove a queued prompt, yours or any as the host |
| `/copy` | Copy the last reply |
| `/leave` | Leave the room |

## Keys

| Key | Action |
|---|---|
| `enter` | Send (Settings → Chat → *Send with* changes it) |
| `shift+enter` | New line |
| `esc` | Stop the run (host, with an empty input) |
| `y`, `a`, `n`, `b`, `e` | Answer the card that waits for you, see [Approvals](#approvals-and-proposals-host) |
| `⌘K` / `ctrl+k` | Search |

The desktop app adds its own, listed in its [README](../desktop/README.md#keyboard-shortcuts).

## Settings

Open them from the app. On the first start, when no agent is set up, the app walks you through it.

- **General**: language, alerts, the sidebar, and whether to ask before deleting a session.
- **Appearance**: theme and colours.
- **Chat**: who the agent answers in new sessions, the key that sends, voice input and how much of the agent's steps to show.
- **AI provider** (host): the agent new sessions run on: an agent app with your subscription (Claude Code, Codex), an API key, a model on this computer, or a server of your own: **API keys → Custom endpoint** takes the address of any OpenAI-compatible server, the model's name and, if the server wants one, a key. Agent apps are installed and signed in here too.
- **Usage and budget**, **Connectors**, **Chat apps** ([chat bridge](chat-bridge.md)), **Devices** ([control from your phone](#control-your-computer-from-your-phone)), **Account**, **Privacy** and **About**.

From a terminal, `plural agent list` shows every provider and what it still needs, `plural agent key <provider>` saves its key (read from the terminal, not an argument), `plural agent use <provider>` makes it the agent, and `plural agent test` asks it one short question.

The key is kept in `~/.plural/credentials.json`, readable only by you, and it is sent only to your own host, never over the network. Keys in the environment (`ANTHROPIC_API_KEY` and so on) keep working. Participants do not see the agent's settings: the agent and its credentials belong to the host.

The model choice is kept in `tui.json` in the data directory.

## Run one task without a window

```bash
plural run "why does the build fail?"
git diff | plural run - --allow nothing
plural run "fix the failing tests" --allow all --json
```

It runs on the agent the environment names (see [configuration](configuration.md)), else on the one set up on this computer (`plural agent use`); with neither it fails. The answer goes to standard output and the rest to standard error. Nobody is there to be asked, so what `--allow` does not cover is refused and named at the end: `nothing` (the default: the agent reads), `edits` (it changes files too) or `all` (it runs commands too). `--allow all` lets the agent run any command as you: use it where that is fine, such as a CI container. A command the agent left in the background is waited for, and the agent goes on with what it printed; one that never ends, such as a server, runs until the time limit. The exit code is 0 when the agent finished, 1 when it failed, 124 when `--timeout` (30 minutes) ran out and 128 plus the signal's number when a signal ended it. With `--json` each of these prints one object with `ok`, `reason` and `error`, also when the task could not start. The session is saved like any other; `--room <id>` goes on with it.

## Other commands

| Command | Purpose |
|---|---|
| `plural host` | Start a room in this folder, see [Start a session](#start-a-session) |
| `plural run "<task>"` | Do one task without a window, see [below](#run-one-task-without-a-window) |
| `plural login [--no-browser]` | Link this computer to your account and start the daemon: opens the browser to approve it |
| `plural login --code <code>` | The same from a code the web page shows, for a computer with no browser to open |
| `plural whoami [--json]` | Show the account this computer is linked to |
| `plural logout` | Forget the account on this computer |
| `plural daemon` | Run the daemon the web and desktop apps use to start rooms; `plural login` starts it for you |
| `plural stop [--daemon] [--dry-run]` | Stop every Plural process on this computer: the daemon, rooms, relays, agents and tools. `--daemon` stops only the daemon of this data directory (`PLURAL_DATA_DIR`) and the rooms it started |
| `plural sessions`, `plural rm <id>`, `plural fork <id>` | List, delete and fork saved sessions, see [Resume a session](#resume-a-session) |
| `plural export <room> [--out <file>]` | Dump a session's event log to JSONL |
| `plural doctor` | Check the environment, the workspace and the provider |
| `plural agent list\|key\|use\|test` | Set up the agent, see [Settings](#settings) |
| `plural remote …` | Control this computer from your phone, see [above](#control-your-computer-from-your-phone) |
| `plural bridge …` | Talk to your sessions from a chat app, see [chat bridge](chat-bridge.md) |
| `plural plugins install` | Install a plugin, see [plugins](plugins.md) |
| `plural relay`, `plural relay-report` | Run a relay for development and read its journal, see [development](development.md) |
| `plural --version` | The installed version |

### Linking a computer to an account

The Plural relay asks hosts to belong to an account. Run `plural login`: it opens the browser, where you sign in and confirm that the code in the page is the one in your terminal, and the terminal collects the result. With `--no-browser`, or when no browser can open (over SSH, say), it prints the address to open anywhere. The web app can instead give you a `plural login --code <code>` to copy (**Link a computer**, in the account settings). Either way the computer proves it holds its host key by signing what it sends, and the accounts service answers with a certificate for that key. It is kept in `entitlement.json` in the data directory and renewed on its own before it runs out; a host sends it when it opens a room on the relay (`PLURAL_ACCOUNTS_URL` names another accounts service, for development). Nobody needs an account to join a room. The relay is asked before a room opens: without an account `plural host` stops with `this relay needs you signed in: run plural login` instead of opening a room nobody can reach.
