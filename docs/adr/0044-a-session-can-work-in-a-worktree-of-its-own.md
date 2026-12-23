# ADR 0044: a session can work in a git worktree of its own

Status: accepted

## Context

Every session works in the folder the person opened. Two sessions in one repository write into the same checkout: one agent's half-done change breaks the other's tests, and the person cannot use the folder while an agent is in it. The usual answer in tools of this kind is a git worktree per task.

## Decision

- **Asked for, not the default.** A new session takes a worktree when it is started with `worktree: true` (`POST /v1/rooms`). A session started the old way works in the folder as before.
- **The daemon makes it, before the host starts.** `git worktree add -b plural/<8 hex> <state>/worktrees/<repo>-<8 hex> HEAD`, from what the repository has checked out (`plural-<8 hex>` where a branch is named `plural`, beside which git cannot keep `plural/…`). One that cannot be finished, or whose host does not start, is taken back whole. The host is started with that folder as its workspace and knows nothing of worktrees: tools, policy and the changes panel work as in any folder. A folder inside a repository opens the same folder inside the worktree; one with nothing committed in it is refused.
- **A note beside the worktree says where it came from** (`<state>/worktrees/<name>.json`: repository, branch, base, folder inside). A session is in a worktree when its workspace is under `<state>/worktrees/` and has a note. No list of rooms is kept, so a session resumed, forked or started from a terminal in that folder is recognised the same way.
- **Lists name both folders.** A room and a saved session keep `project` as the folder they work in, and add `worktree` (`branch`, `base`, `repo` named like a project). The app lists the session under the repository, and a paired device may use it when that repository is shared with it (ADR 0020).
- **Merging is the person's act** (`POST /v1/sessions/{room}/worktree`). What the agent left uncommitted is committed on the session's branch, without the repository's hooks. Then the commit the session's folder is at is merged into the base, which the repository must have checked out: an agent may have left its own branch for another one, and commits it left there still count as unmerged. A merge that does not go through is aborted: the person's folder is as it was, and the reason names the files. One merge at a time runs in a repository. Refused before anything is committed: while the repository or the session is in the middle of another merge, which stays as it is, and when a repository was made inside the worktree, whose files a merge would not bring. The session goes on in its worktree.
- **Discarding is the person's act too** (`DELETE`): the host is stopped, the worktree and its branch removed. The chat stays until the session is deleted, and with it the note, marked `discarded`, so the chat is still listed under its repository. It is refused while a host elsewhere serves the session, and while another session works in the same worktree (a fork, an earlier prompt edited), which the answer names.
- **Deleting a session never deletes work.** Its worktree is cleared away, by the app and by `plural rm`, only when no other session works in it and nothing would be lost, wherever its base is by then: every commit of its folder and of its own branch is held by another branch, a remote one or a tag, and git sees no file that is not committed. Otherwise, when git cannot say, and when git itself refuses to remove it (a submodule), the folder and the branch stay. Files git ignores go with the folder, as with `git worktree remove`. A folder that is gone already leaves its branch, which is judged the same way.
- **What cannot be told is said.** A worktree's standing counts the commits its base lacks. When the base is gone or git fails, the answer adds `unknown: true`, and the app does not call the work merged.
- **Only the apps on this computer** may read a worktree's standing, merge or discard: they change the person's repository. An older daemon would ignore `worktree` and put the agent in the person's checkout, so the daemon says `worktrees: true` in its status and the client refuses without it.

## Consequences

- Sessions in one repository no longer step on each other, and the person's checkout stays theirs.
- A worktree has no `node_modules`, virtual environment or untracked `.env`: the agent installs what it needs, like in a fresh clone. Copying such files in is left for later.
- The changes panel shows what is not committed in the worktree. Work the agent committed shows as commits ahead of the base, not as a diff against it yet.
- A base that was a bare commit (detached HEAD) cannot be merged into from the app.

## Alternatives

- **The host makes the worktree.** It would then know two folders and every tool would have to choose. Refused: the host stays a program that works in one folder.
- **A worktree inside the repository** (`.plural/worktrees`). It would show up in the person's `git status` and editors. Refused for the state directory.
- **Rebase or squash on merge.** A plain merge keeps the agent's commits as they were approved, and never rewrites the person's branch.
