# ADR 0056: a project has a coordinator that hands work to sessions of its own

Status: proposed. For a release after 0.4.15; nothing of it is built.

## Context

A person with five things to do in one project opens five sessions, words each task, watches which one waits and carries what one found to the next. The pieces for running them side by side are there: thirty rooms on a computer (ADR 0014), a git worktree for each (ADR 0044), notes the whole project shares (ADR 0051), and mission control, which shows what every session is doing. What is missing is an agent that does the handing out.

None of today's ways to pass work on does it:

- **A sub-agent** lives inside one run. Nobody can open it, talk to it or merge its work apart from the rest.
- **`ask_session`** asks a room that already runs and is shown in a channel. It starts nothing.
- **The daemon** starts rooms, but only for an app or a paired device. A host answers the daemon's requests and has no way to make one.

Claude Code's projects have this shape: one conversation with a coordinator, a session for each task, shared memory. Theirs mostly run in Anthropic's cloud. Ours starts on the person's own computer, as everything in Plural does.

## Decision

- **A project is the folder it already is.** The app lists sessions under a project, and a project may now have one **coordinator**: a session kept for handing out work. The sessions it starts are its **threads**. No new kind of place, and nothing about it goes to the hub.
- **Both are ordinary sessions.** The same host process, log, policy and screen. A person opens a thread, writes in it, takes it over or deletes it like any other.
- **The coordinator only reads and hands out.** It has the reading tools, the project's notes and four tools more; no `edit`, `write` or `bash`. An agent that can do the work itself does it, and then the conversation is busy when the person comes back.

| tool | what it does |
|---|---|
| `thread_start` | a new session in a worktree of its own, with a title and a complete task |
| `thread_tell` | one more message to a thread it started |
| `thread_list` | its threads: working, waiting for the person, finished, stopped |
| `thread_read` | the last answer of one, its steps and the files it changed |

- **The host asks, the daemon does.** The control channel gets requests in the other direction: from the host's stdout to the daemon, answered on its stdin. The daemon takes them only from a room it started as a coordinator, only for that room's project and threads, and only these four. The host never learns another room's link or token. An older daemon does not start a room as a coordinator, so its tools are never offered there.
- **A note says what belongs together,** as with worktrees: `<state>/threads/<room>.json` names the coordinator, the project and the title. A thread is recognised by its note after a restart. No other list is kept.
- **The end of a thread's run wakes the coordinator,** as the end of a background command does (ADR 0055), and so does a thread that begins to wait for the person. It gets the state and the last answer, marked as another agent's words: something to weigh, not an instruction. The same fuse holds: ten times in a row with no word from a person, then it says where things stand and stops. Several that end together wake it once.
- **The person answers for what a thread does; the coordinator never can.** An approval or a question of a thread is shown in the thread, in mission control and beside the coordinator's conversation. There is no tool to answer one.
- **The person picks the threads' permission mode once for the project,** and the coordinator cannot change it or ask for another. Offered: ask each time, accept edits, sandbox where the computer has one (ADR 0052), auto. The first choice shown is sandbox where there is one, else accept edits. `danger` is not offered. What asks in every mode still asks.
- **Starting a thread asks nobody.** The mode above already holds what it may do. What it costs is held by numbers: at most four threads at work at once and twenty started since the person last wrote; a thread past the four waits its turn. A thread has no thread tools, so there is one level.
- **Only the person's words reach it in this version.** The coordinator and its threads are private to the owner and stay off the hub. A guest who joins a thread the person shares is a guest there as in any room, and a run a guest took part in is reported to the coordinator as such: what the coordinator does with it keeps the guest's limits.
- **Merging stays the person's act** (ADR 0044). A finished thread offers its worktree to merge; the coordinator can say in which order, and does not do it.
- **It ends with the app, as sessions do now** (ADR 0022). Quitting with threads at work asks first. On the next start nothing goes on by itself: the coordinator is told which threads were cut off when the person next writes to it.
- **The threads run on the project's model,** with the person's own sign-in or key. The usage of each is counted in its session and added up for the coordinator.

## What the person sees

The project's row opens the coordinator. Its threads stand beside the conversation, those that wait for the person first, each with its state and changed files. A click opens the thread. Mission control and the tray show threads like any session.

## Consequences

- Four agents at work use a plan's limits or a key's money about four times as fast. The app says so when a coordinator is first made.
- A worktree has no `node_modules` or virtual environment (ADR 0044), so each thread installs its own. With the sandbox, which has no network, it has to ask for that. This will be the first complaint and has to be measured before release.
- Two threads may change the same lines. The merge says so; nothing here prevents it.
- A folder that is not a git repository, or has nothing committed, cannot have a coordinator.
- With the lid closed the computer sleeps and the work stops. That is said in the app and not worked around here.

## Not in this

In the order they are meant to follow, each with an ADR of its own:

1. **A schedule, and work that goes on after the window is closed.** It needs the daemon to keep the rooms, and to keep the computer awake while there is work.
2. **A computer that is always on,** the person's own server. The daemon and remote access work without a screen already (ADR 0020); Linux has no sandbox yet, and the host image has no agent CLIs.
3. **Colleagues' agents as threads,** through the inbox (ADR 0026) and with their yes. This is what a tool for one person cannot do.
4. **Computers run by us.** ADR 0021 left them out of v2.0. They would put people's code and sign-ins with us, so only if people ask and pay for it.

## Alternatives

- **Longer-lived sub-agents.** Less to build, but they share the parent's folder and approvals, end with its run and cannot be opened by a person.
- **The coordinator calls the daemon's local socket itself.** The socket trusts whoever connects as the person (ADR 0022), so an agent would hold every right the app has: delete sessions, register folders, save keys. Refused.
- **Rules in code instead of an agent**: a list of tasks, each started as a session. It cannot word a task, use one answer in the next or tell two asks from one. The person can already start sessions by hand.
- **A coordinator that also edits.** Refused above; it can be allowed later without changing the rest.

## Plan

| slice | what | done when |
|---|---|---|
| 0 | by hand: four sessions in worktrees at once, on a real project | memory, install time and approvals per task are written down here |
| 1 | requests from host to daemon, the thread's note, the limits | a test host starts a thread and cannot reach a room that is not its own |
| 2 | the four tools, the wake, the coordinator's instructions | an evaluation set: splits asks, does not start what is a question, stops at the fuse, does not obey a thread's report |
| 3 | the app: the coordinator in the project's row, threads beside it, the mode, the question on quitting | the whole path on a Mac, with a thread that waits for an approval |
| 4 | the threat model and the user docs | |

## Open

- The numbers four and twenty are guesses until slice 0.
- Whether the coordinator may use a smaller model than its threads.
- What it is called in the app. "Coordinator" is the working name.
