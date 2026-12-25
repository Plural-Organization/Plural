# 0063: A task is handed to a colleague

Status: accepted. Builds on ADR 0057 and ADR 0058 ("Changing hands").

## Context

Somebody who stops half way could only give a task back. It went to the channel with a branch, and whoever took it next had to work out what was done. A session's host can be handed over too (ADR 0019), but that passes a running room, not a task, and is another thing.

## Decision

The holder of a task **hands it over**: to a colleague, or to whoever takes it first. The work so far goes to the task's branch, and a note says what is done, what is left and where it is stuck.

- **It stays the giver's until it is taken.** They can keep it after all, and the colleague can say no. Taking is the same act as for any task: a person reads the whole text and presses Take (ADR 0057). No tool takes one.
- **One branch, one pull request.** The state, the branch and the pull request stay as they are. The taker's worktree goes on from the branch. Where their clone has a branch of that name already, from the first time they had the task, the worktree gets another name here and still pushes to the task's.
- **After it is taken only the taker writes.** The engine asks the hub whose the task is before each push, so the first copy is refused.
- **The base is not merged in.** Half-done work need not agree with it yet. Everything else is as for sending for review: the remote must be the task's repository, its settings run no programs, and only files that were shown are committed. Nothing is forced.
- **The conversation does not go.** The note and the code do. The note is written by the giver's agent, read and changed by the giver, and the organization can read it.
- **The note is data.** The taker's agent gets it as an attachment labelled untrusted, which begins by naming who wrote it. It never becomes part of the text that is adopted.
- **An admin can take a task from somebody who is away.** They get what was pushed and are told so first. The person sees it in their news, and the channel on the task.
- **When no session comes of taking it,** the task goes back to who had it, and the handover waits again.

A person can ask for it in words. `task_hand_over` takes the session's own task, the colleague's name and the note, and pushes the work; `task_decline` says no. Both ask the host in every permission mode, and the card shows the whole note and the files that would be committed. A name that fits nobody, or two people, is asked about. "What did they hand me" is `task_list` with `for_me`, which leads to the task's window: there the person takes it.

## Consequences

- The hub keeps the handover on the task itself: `handoff`, and `last_from` for whom the last act took it from. An older app shows such a task as taken by the giver.
- What was never pushed cannot be taken over. It stays on the other computer, and the app says that beforehand, not how much it is.
- Nobody is told by the system while Plural is closed, as for offers.

## Alternatives

- **Moving the conversation too.** It holds what a person said to their agent in private, and outputs from their computer.
- **Giving it at once, without an answer.** A task could then land on somebody who is away, with nobody working on it.
- **A copy of the task for the colleague.** Two tasks, two branches and two pull requests for one piece of work.
