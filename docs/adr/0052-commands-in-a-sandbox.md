# ADR 0052: commands in a sandbox, as a permission mode

Status: accepted

## Context

By default each command waits for the host. Auto mode asks about none, and a command there can do all the host's account can. People tire of the first and take the second. Most commands (tests, linters, `git commit`) need neither the network nor anything outside the project.

## Decision

- **A mode of its own, `sandbox`, between accepting edits and auto.** Nothing changes for who does not pick it. It is offered only where the host has a sandbox.
- **macOS first, with the system's `sandbox-exec`.** Its profile denies by default. A command writes in the project, its git data and a temporary folder of its own; reads the system and tools, not secrets, the sign-ins of other agents, other projects, the person's folders or what other programs keep in temporary folders; has no network, no Unix sockets, no way to steer other programs and none to read their environment, where keys are.
- **Files that make other programs run things stay closed inside the project too**: the same list the file tools hold to. `.git` cannot be renamed, so it cannot be changed under another name and put back. A project that itself stands in a closed folder, as the worktree of a session does, is open but for such folders of its own.
- **The policy decides, the runner obeys.** The gate marks a call as boxed; without a box the runner fails, never runs it outside.
- **A way out that asks.** A boxed command that fails tells the agent what the box is. It may call again with `outside_sandbox`, which goes to the host with a warning, for a trusted participant's run too.
- **What asked in every mode still asks**: a guest's run, a command that cannot be undone.

## What this does not do

- Linux and Windows: no box yet. `bwrap` is the likely one for Linux; it is not on every computer and has to be tested there.
- `sandbox-exec` is marked deprecated by Apple. It works on the systems we support, and browsers rely on the same mechanism. If it goes, the mode is no longer offered.
- A file the command changes in the project may be run later outside the box, by a person or an approved command. Undo and the diff show edits, not what commands changed.
- Tools of MCP servers and plugins run outside and ask as before.
