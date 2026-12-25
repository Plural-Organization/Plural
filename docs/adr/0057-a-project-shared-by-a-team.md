# ADR 0057: a team works on one project, and each task runs on the computer of who took it

Status: proposed. For a release after 0.4.15; nothing of it is built. Builds on ADR 0056 and amends ADR 0026 (what a colleague's task may do).

## Context

ADR 0056 gives one person a coordinator for the work in one folder. A team has the same need between people: who does what, what waits for whom, and what was decided.

Most of the parts are on the hub: a channel has members, a chat with topics, pages of context, connectors and shared rooms (ADR 0021, 0027, 0030). `@Plural` answers in its chat (ADR 0033). A `task` reaches a colleague's inbox and starts in a session on their computer (ADR 0026). Three things are missing:

- **A list of the work.** A task is a message between two people. Nobody else sees it, and it has no order or dependency.
- **Somebody who splits a goal into tasks** and notices that one is done and another can start.
- **A task that can be worked on in peace.** It runs as a guest's prompt, so each edit and command asks. That is right for a stray request and unbearable for a day's work.

Claude Code's projects have a coordinator, but a project there belongs to one user and cannot be shared. Working together is what Plural is for.

## Decision

### A shared project is a channel with a goal

- **A channel may have a goal, repositories and tasks.** It is then shown as a project. Members, chat, pages, connectors and rooms are the channel's own and work as before. There is no second hierarchy with rights of its own.
- **A repository is named by its remote**, never by a folder. Each person says once which folder on their computer is their clone; that stays on their computer.
- "Project" in ADR 0056 is a folder on one computer. A shared project is work of a team, and may span several repositories. In code this one is `team_project`, so the two never meet.

### Tasks live on the hub

A task has a title, a text of up to 8,000 characters, a repository, who made it (and whether an agent wrote it), who has it, what it depends on, a state, and links: the room, the branch, the pull request.

`proposed` → `open` → `taken` → `review` → `done`; or `dropped`. A taken one also shows if its thread is working, waits for its person, or is offline, as a room's status does today.

- **What an agent writes by itself is `proposed`.** A member makes it `open`, one at a time or a list at once. What a person asked their own agent to add, and saw before it was sent, is `open` (below).
- **A person's agent may prepare a task from one line.** It reads their clone in a session that can change nothing, asks at most three questions, and writes the text or proposes to split it. The person reads and creates it; nothing reaches the hub before that.
- **Offering a task to a person puts a `task` in their inbox.** They take it, decline it or leave it. An open task may be taken by any member. Two who take it at once: the hub gives it to the first.
- **A person closes a task,** by hand or by merging its pull request. Neither a coordinator nor the thread that did it does.
- A task and its text are read by every member of the channel, and are kept on the hub in plain text, as the chat is.

### Many tasks stay out of the way

A list that is easy to add to grows. The tab answers "what now", and the rest is one line below it.

- **A task that nobody has taken is in "now" or "later".** The tab opens on now: what is offered to the reader, what is at work, what is in review, and what the team chose to do next. Under it are "Later" and "Done", each one line with a count; later opens with a search and two filters, mine and by repository.
- **A new task goes to later,** unless its author offers it to somebody or says "now". Any member moves it. Taking one, from either, puts it at work; one that is given back returns to now, one that was declined to later.
- **Up to seven wait in now.** Whoever adds an eighth is asked which one goes to later, and may say none.
- **What nobody touched for 30 days in later is archived** by the hub. An edit, a comment or a move counts as a touch, and a task that another waits for stays. Archived is not deleted: search finds it, one click brings it back. Its author gets one summary for all of theirs, not a message for each.
- **A taken task with no run, commit or answer for three days** asks its taker, and only them: go on, or give it back.
- **A number is shown only for what waits for the reader.** The size of later is never a badge.
- **The agent looks for one like it before it adds** (below), and offers to add to that one's text instead. The author of the older one sees the change.
- **"Sort the tasks out"** is asked of an agent by a person. It reads later and the code, and returns one list: which are the same, which are done already and by what commit, which should come to now, which belong to another channel. The person unticks what is wrong and applies the rest; each can be undone. The agent has no tool that does it without them. What a task says is read there as other people's text.

No priorities, labels, sprints or states of one's own. They do not make the list shorter, and somebody has to look after them. Seven, thirty and three are guesses until a team has used them.

### A person asks their agent to add a task

"Make a task of this and put it in #checkout" works in any session, whatever folder or channel it is in. This belongs to the first release.

- **The agent gets `task_create(channel, tasks)` and `task_list(channel, query)`**, beside `ask_colleague`. Each task has a title, a text, a repository, to whom it is offered, whether it is for now, and what it comes after. Only the title and the text are needed.
- **The channel is found by its name** among those of the person's organizations. With none named it is the session's own. When none or more than one fits, the agent asks; it does not guess. The repository is the session's, by its remote, if the project has it. A channel with no tasks yet gets its first one this way.
- **The agent writes the text to be read alone:** what to do, when it is done, and the files or decisions of this session that matter. It looks through the tasks first, archived ones too, and offers to add to one like it.
- **The person sees it before it leaves the computer.** The rule is `ask`, as for `ask_colleague`: a card with the channel, the whole text, the repository and to whom it is offered. They create it, change it in place, or do not. Several tasks asked for at once are one card with a list.
- **Creating it there is the person's act:** the task is `open`, theirs, and marked as written with an agent. The card in the chat and the offer in a colleague's inbox follow as for any task.
- **They may let a session add to one channel without the card.** That holds only for a run of their own prompt that has read nothing from other people; a colleague's prompt, a page, a chat message or a connector's result brings the card back. Otherwise a text somebody else wrote could fill the team's list in the person's name.
- **It only adds,** a new task or, on the same card, to the text of one like it. Nothing starts, and no tool opens, takes or closes a task. The link to it comes back to the session, so "take it" is one click.
- In the chat, `@Plural, make a task of this` gives a `proposed` one with "Open" on it, as nobody saw the text before.

### A task has files, and what an agent made

A screenshot, a log or a mockup says what a text cannot, and the result of a task is not always code: it may be a report or a page.

- **A file on a task is an attachment of its channel** (ADR 0026), in the same private store with the same limit of 5 MB. A task has at most 10. There is no second store and no second way to upload.
- **What an agent made is a file too**, marked so: a page in one HTML file, a report in Markdown, a picture, a log. It opens inside Plural. A page runs in a frame of its own, without network and without access to the app.
- **Every member adds files until the task is closed.** Who added a file, the task's author or an admin takes it off. The text and its version stay as they are, so a file added meanwhile does not stop anybody from taking the task.
- **The agent adds files with `task_create` and `task_attach`,** and the person confirms each time, as for the text.
- **Who takes the task gets the files with it,** as data from other people. Only the text they read is adopted.

Not here: versions of a file, larger files, and files through the connector.

### From Claude itself, through Plural's connector

Later than the first release, and wanted: a person works in their own Claude, in the app, on the web or in Claude Code, writes "put a task in Plural, in #checkout", and it is there. From the answer they go on in Plural.

The connector there is today (`mcp`) cannot do this. Its one tool sends a chat to a session, its address holds a secret that stands for a computer and not for a person, and it answers only while that computer is on. What has to change:

- **People sign in with their Plural account.** OAuth, which one remote server can offer to every Claude app and to Claude Code ([Claude's requirements](https://claude.com/docs/connectors/building/authentication.md)). The consent screen names the organization and what is granted: read the names of channels and the tasks, add tasks. Nothing about sessions, code or approvals. A person can end it in Plural's settings. The secret address stays for handing over a chat until that moves to the account too.
- **It speaks to the hub, not to a computer,** so it works with the person's Mac asleep.
- **Tools:** `channel_list`, `task_list` and `task_create`, with the arguments of the agent's own. Same limits, same checks, same redaction, done on the hub.
- **The task is `open`, theirs, and marked "from Claude".** Claude asks before it uses a tool unless the person told it not to, and Plural cannot see which; so here Plural does not claim that the text was read. It runs nowhere until somebody reads and takes it. A daily limit holds, and its author can drop it in one click.
- **The answer brings the person into Plural:** a link that opens the app at the task, with "Take" on it, or the web page where the app is not installed. `plural://` opens only sessions and organizations today and needs a kind for tasks. The link shows; it never takes.
- **What the chat knew goes in the text.** Taking the task then starts a session that can go on from there, without the chat itself being copied.

It is the same server for other assistants that take remote MCP servers with OAuth; each has to be tried.

### Taking a task makes it one's own

This amends ADR 0026, for tasks of a shared project only. A `task`, `ask`, `review` or `handoff` sent any other way stays a guest's prompt, as before.

- **"Take" starts a thread at once:** a session on this computer, in a worktree cut from the project's base branch as the remote has it now, with the task as its first prompt.
- **The prompt counts as the taker's own** and runs in the permission mode they choose for this project on this computer. Offered are those of ADR 0056; `danger` is not. The log keeps who wrote the task.
- **They take what they have read.** The whole text is shown, with nothing folded and hidden characters made visible, beside the mode it will run in. Taking names the version shown; if the text changed meanwhile, the hub refuses and the new one is shown.
- **Only that text is adopted.** Pages, chat messages, attachments and other tasks it points to stay data from other people, labelled as they are today.
- **What comes later is not adopted.** An edit of the text or a comment is shown to the person, who passes it on or not. A colleague who writes in the thread is a guest there, and their prompt taints the run as in any room.
- **No rule takes a task.** Each is a person's click.

What is given up: today a harmful text in a task is stopped at each write and command. After this it is stopped by the person who reads it, and then by what the mode still asks. Sandbox mode, the first choice where there is one, keeps commands off the network and inside the project.

### Code travels by git

- A thread works on a branch and in a worktree of its own, and the result reaches the others as a pushed branch or a pull request. The hub holds the link, not the code. ADR 0058 says how.
- Sending work for review is the person's click. Merging stays with the team's own review.
- **The thread is shown in the project unless its person says otherwise** when they take the task. Sharing shows the whole log, past included (ADR 0025), so the button says it. Of a private thread the project sees only the task's state.

### The coordinator, in two modes

A project has at most one coordinator at a time, or none: tasks made and taken by people work without it. It reads the goal, the tasks, the pages and the chat; it proposes tasks and to whom to offer them, says what a finished one unblocks, and suggests pages for what was decided (`context_propose`). It answers when it is mentioned and when a task changes state, not to every message. It cannot take, open or close a task, edit code, run commands or answer an approval.

| | on a member's session | on the hub |
|---|---|---|
| runs | on that member's computer, as an ordinary session | as `@Plural` (ADR 0033) |
| paid by | their login or key | the organization's key |
| answers | while their computer is awake | always |
| sees code | the files git tracks in their clone | no; it asks rooms |

The mode is a setting of the project, changed by whoever may change the channel. The member's mode is built first: it reuses ADR 0056 and needs no organization key.

**On a member's session:**

- **A member offers their own computer.** Nobody is made coordinator by somebody else, and they stop it at any time.
- **The hub gives one computer the seat,** held by a heartbeat, and refuses a second. When the computer is gone for two minutes the project says so, mentions wait, and any member may press "Coordinate on my computer".
- **What it knows is on the hub, not in its session.** Goal, tasks, pages and chat are enough to go on from. It also keeps one page, "Where things stand". The next coordinator starts from these; the log of the last one stays with its owner.
- **Colleagues' words reach it as a guest's.** The owner answers the first time each person speaks to it: always, this once, no. A daily ceiling of tokens is set when it is turned on; past it, mentions wait and the project says why.
- **It reads only what git tracks** in the clones the owner named for this project: not `.env`, not other folders. Colleagues can learn through it anything it reads, and the owner is told so when turning it on. What it posts passes the same redaction as any upload.
- **Its messages say what they are:** the coordinator's, on whose computer. They are never shown as the owner's own words.

### With a personal coordinator

A person who took a task may give it to their coordinator of ADR 0056, which splits it into threads on their computer. The team sees one task.

## Consequences

- No computer of ours runs anyone's code. The hub gets tasks, a seat and routes for both.
- A project moves only while somebody is there to take work. A task offered to a person who is asleep waits; an open one can be taken by another.
- Every member of the organization sees every channel (ADR 0021), so there are no secret projects.
- The hub in production is not in this repository. Its part here is written from the ADRs and has to be checked against it.

## Alternatives

- **A project as a new thing beside channels.** It needs its own members, chat, pages and rights, and people would ask where to write. Refused.
- **Tasks stay a guest's prompt, and the taker marks the sender as trusted.** Trust covers everything that person sends from then on (`trusted.set`); this covers one text that was read.
- **Members' agents take tasks by themselves.** Then anyone who can write a task runs code on a colleague's computer. Refused; a schedule or an always-on computer does not change this.
- **The coordinator's session as the source of truth.** The project would stop with one laptop.
- **GitHub Issues or Linear as the list.** Teams that have them will want them, through connectors. A list of our own is needed for taking a task, the thread and its state; a link both ways comes later.

## Plan

| slice | what | done when |
|---|---|---|
| 1 | tasks and goal: wire models, fake hub, client | a two-account contract test: two take one task, a changed text is refused, no access from outside |
| 2 | "Take": worktree from the remote's base, the taker's provenance and mode, state sent back | tests that a page, a comment and a colleague's prompt are not adopted |
| 3 | the app: goal, tasks, now and later, search, the archive, who is on what, what waits; `task_create` and `task_list` for the agent | a team of two finishes a real feature with no coordinator, and one of its tasks was added by asking an agent in another channel's session |
| 4 | the hub in production | the contract test passes against it |
| 5 | the coordinator on a member's session: seat, ceiling, who may speak to it | it moves to another computer with nothing lost |
| 6 | `@Plural` as the coordinator | the same evaluation set as slice 5 |
| 6a | "sort the tasks out" | on a list of a hundred with known duplicates and finished ones, nothing is closed that should not be |
| 7 | the connector: sign-in, `channel_list`, `task_list`, `task_create`, a link to a task | with the computer off, a task made in the Claude app and in Claude Code is in the channel, and its link opens it in Plural |
| 8 | reviewing a change by seeing it (ADR 0059): what changed, the page, comments on it | a colleague reviews a change to the front end inside Plural without fetching the branch |

Slices 1 to 4 are useful alone and can be released first. "Take" builds on the worktree of ADR 0044, as ADR 0058 changes it; slice 5 needs ADR 0056; slices 6a, 7 and 8 need only 1 to 4, so they may come before the coordinators.

## Open

- **Whether a personal subscription may pay for a coordinator that serves a team.** Anthropic describes subscription limits as meant for ordinary, individual use and does not name this case. Ask before release; until there is an answer the app recommends an API key for this mode. Other vendors' terms have to be read too.
- Whether taking a task needs a contributor's seat (ADR 0042).
- Whether an archived project's tasks can still be read, and for how long.
- What the app calls it: a project, or a channel with tasks. Tasks are a tab of the channel, a list by state; a message can be made a task, and a task is shown as a card in the chat.
