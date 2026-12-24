# ADR 0058: a task of a shared project has one branch, one worktree and one person who writes

Status: proposed. For a release after 0.4.15; nothing of it is built. Says how the code of ADR 0057 moves; builds on the worktrees of ADR 0044.

## Context

A session can already work in a worktree of its own (ADR 0044). It was made for one person, and four things in it do not hold for a team:

- It is cut from **what the folder has checked out**, without asking the remote. Two people start from two different places.
- Its branch is `plural/<8 hex>`, which tells a colleague nothing.
- Its work ends by a merge **into the person's own folder**. A team ends it with a push and a review.
- It has no `.env` and no `node_modules`, and each session finds that out by itself.

## Decision

### Who has what

- **Everyone works in their own clone, on their own computer.** Nothing is shared but the remote. A worktree lies in the taker's state folder, so their checkout is not touched, and neither is anybody else's.
- **One task: one repository, one branch, one worktree, one writer.** Who takes three tasks has three worktrees. A change that spans two repositories is two tasks, one after the other.
- **Two people do not push to one task's branch.** Who wants to help joins the thread, where the taker's agent does the writing, or a part becomes a task of its own.

### Taking

- **The clone is found by its remote.** The first time, the person picks the folder of their clone or has it cloned; its remote must name the task's repository (`repo_id_from_remote`). Which of its remotes that is, is remembered, for people who work from a fork.
- **The branch is cut from the base branch as the remote has it now.** The daemon fetches first. The base is `main` or what the project names for that repository. With no network the taking stops and says so: an old base is a conflict later. Nothing of what the person has checked out or left uncommitted goes in.
- **The branch is named after the task**: `plural/t<number>-<words>`, the number counted in the organization, the words a person may change. If the remote has that branch already, a suffix is added; it is never written over.
- **The hub records the taking first,** then the worktree is made. When it cannot be made, the task is given back and the reason is shown.

### Making the worktree ready

- **A repository may say how to prepare a fresh copy**, in `.plural/setup.json`: one command, such as `npm ci`. It comes with the code, so each person approves the exact command on their computer once, and again when it changes, as for a server of the team (ADR 0021). It runs before the first prompt, outside the sandbox, since it needs the network.
- **Files git does not track are copied from the person's own clone,** from a list they choose: `.env.local`, for one. The list and the files stay on their computer. The project can say which names are needed, never what is in them.
- **Each worktree gets a port range of its own** in `PLURAL_PORT_BASE`, so two dev servers on one computer can run at once. Only a setup that reads it gains from it. A local database is still shared between the worktrees of one computer, and that is said when the second is made.

### While it is worked on

- **How far the base has moved is shown**, after a fetch every ten minutes while the thread is open. "Update" merges the base into the branch, in the worktree, between runs. It is a merge and not a rebase: a pushed branch is never rewritten.
- **A conflict is the agent's to solve and the person's to look at.** It stays in the worktree, the thread gets it as its next prompt with the files named, and nothing is pushed until the person has seen the result.
- **Two tasks that touch the same file say so.** The host sends the names of the files its thread changed with the room's status, and the project shows both people "Alia changes this file too". A warning, not a lock. Conflict warnings went with v1 teams (ADR 0032) and come back this way. A private thread sends no names.
- **What is only on one computer is shown as such**: "3 commits, not pushed".

### Ready for review

"Send for review" is the person's click. In order:

1. what is not committed is shown and committed on the task's branch, without the repository's hooks, as for a merge today; a file that came after the person looked stops here;
2. the base is fetched and merged in; a conflict stops here, the merge is taken back, and the person may hand it to the agent as a prompt;
3. the branch is pushed with the person's own git sign-in. Not by the agent, whose sandbox has no network; never with force;
4. a pull request is opened with the person's `gh` when it is signed in, else the page to open one is offered; a branch that has one keeps it;
5. the task goes to `review` with the link.

The person may name a colleague to look at it. It waits in their inbox until they say that they looked. The hub knows accounts, not GitHub logins, so GitHub is not told, and looking approves nothing there.

How a reviewer sees the change, with a description of what is different, is ADR 0059.

What reviewers ask for is done in the same thread, worktree and branch, and "Send" pushes again. Tests are not run by us here: the repository's own checks are what counts.

### What comes back from the review

The app reads the pull request once a minute with the person's `gh`, while it is open.

- **A check that failed is repaired without asking**, and the repair is pushed. This is the one push without a click, so it is narrow: the session was at exactly what is pushed, nobody else in it may write, the agent left no commits of its own, and nothing in `.github/` changed. Otherwise the change waits for the person. Two tries, then it stops. A switch turns it off.
- **The log is somebody else's text.** It goes to the agent quoted, as data, in the mode the session has, and never in the danger zone.
- **A remark waits for the person**, who gives it to the agent and sends the result. On a public repository anybody can write one.
- **Nothing is written on GitHub in the person's name** but the commits: no answers, no resolving, no merging.

### The end

- **A merged pull request closes the task.** Merging is a person's act already, so this does not ask twice. The taker's computer sees it; where it cannot (no `gh`, another service), a person closes the task by hand.
- **Then the worktree is cleared away** when nothing would be lost. `retire` cannot see that after a squash merge, as the base has none of the branch's commits: the head that was merged, as the pull request names it, has to be the head the worktree is at. Otherwise it stays, and the app lists it with its size.
- **A pull request closed without a merge** leaves the task in `review` and asks the taker: go on, give it back or drop it.

### A task that waits for another

It can be taken **when the one before it is done**, that is, in the base. Until then "Take" is not offered, and who might take it can read it and ask to be told. Branches cut from another task's branch are left out of the first version: after a squash merge the second branch holds the first one's commits again, and each such pair ends in a conflict.

### Changing hands

A task can also be handed to a named colleague with the work so far (ADR 0063).

- **Giving a task back** pushes the branch first, when the person agrees, and the task keeps its name. Who takes it next gets a worktree on that branch and a handoff note written by the first one's agent (ADR 0026). The first worktree no longer pushes.
- **A taker who is away** still has the task. They, or whoever may change the channel, release it. The next one starts from what was pushed; if something was not, the project says how many commits stayed on the other computer, as last reported.
- **The conversation does not move with the task.** The thread is its owner's; if it was shared, it can be read.

## Consequences

- The first task in a repository takes longer: a clone to point at, a command to approve, files to choose. The next ones start at once.
- Dependencies are installed once for each worktree, in time and disk. At most four at work at once (ADR 0056) and the clearing above keep it bounded; it has to be measured on a large repository.
- A repository whose git config runs programs is refused a worktree today (`_refuse_programs`), Git LFS among them. A team with LFS cannot take tasks until that is solved.
- Submodules are not filled in, as today.
- The pull request step knows GitHub first. Elsewhere the branch is pushed and the rest is by hand.

## Alternatives

- **One shared branch for the project.** Everyone's half-done work meets at once, and the tests of one fail from the code of another. A project that wants its work gathered before `main` names such a branch as its base; tasks still get their own.
- **Pushing after every run**, so that no work is tied to a laptop. It starts the team's checks each time and shows work the person has not looked at. May be offered as a choice later.
- **The agent pushes and opens the pull request itself.** The person would approve a command instead of a result, and the sandbox would need the network.
- **Copying the whole folder instead of a worktree.** It brings `node_modules` and `.env` along, and with them everything else that was lying there.

## Plan

This is slice 2 of ADR 0057, in this order: the base from the remote and the branch's name; sending for review; the setup command and the copied files; how far the base has moved; the names of changed files; changing hands. The first two are enough for two people to finish a feature.

## Open

- Whether `.plural/setup.json` should read what teams already have, such as `.devcontainer` or Claude Code's worktree settings.
- How long a taken task with no work on it stays with its taker before the project asks.
