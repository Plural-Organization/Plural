# ADR 0051: the agent remembers a project, and the host approves each note

Status: accepted

## Context

What a person taught the agent in one session was gone in the next. Claude Code keeps such notes for one person, on their computer. In Plural a team works with one project, and the same thing should not be taught to each one's agent.

## Decision

- **One file in the project, `.plural/memory.md`, a line a note.** People can read, edit and commit it; committed, the whole team's agents know it. It holds up to sixty notes of three hundred characters, and is read again at the start of each run.
- **A session in a git worktree (ADR 0044) keeps the notes of the project it was cut from.** Read and written there, they are the same for every session of the project, a note outlives the worktree, and a merge does not meet two versions of the file.
- **`remember` adds, replaces or forgets one note.** The agent does it when it is corrected or told something that will matter later. It changes that one line; headings, other lines and notes past the sixtieth are somebody's and stay as they are.
- **The host answers for each note, in every mode.** A note is read by every later session, so one that a guest, a file or a command slipped in would keep working. "Always" is not offered, and the file tools cannot change the file unasked.
- **A link in the file's place is not followed.**

## What this does not do

- Notes are per project. What is true of a person everywhere belongs in their own instructions.
- A teammate's note that comes with `git pull` is trusted like `AGENTS.md`.
