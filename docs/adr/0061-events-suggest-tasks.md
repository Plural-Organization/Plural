# ADR 0061: events on GitHub suggest tasks

Status: proposed. For a release after 0.4.15. Builds on the tasks of ADR 0057.

## Context

Part of a team's work begins with something that happens, not with an idea: the main branch goes red, somebody reports a bug. Today a person has to notice, then write the task by hand.

Other products start an agent on such an event at once. Here an agent runs on a person's computer, with their subscription and their rights. An agent that starts because a stranger opened an issue spends somebody's tokens and reads text nobody has seen.

## Decision

**An event suggests a task. It starts nothing.** The task is `proposed`, a state ADR 0057 already has; a person accepts it, and a person takes it, having read it. This is the whole difference from an automation, and it is kept: there is no switch that makes an event start an agent.

### What is watched

An owner or admin sets it per channel and repository of that channel, on GitHub only:

- **a check failed** on the branch the channel's tasks are cut from;
- **a new issue**, or only those with one label.

It is off until somebody turns it on.

### One task for one trouble

- A check gives one task until it is fixed. Failing again adds nothing.
- When it passes while its task is only proposed, the task goes. One that was accepted stays: somebody planned it.
- "Not needed" holds until the check has passed once. Failing again after that is a new trouble.
- An issue gives one task ever. Closing, deleting or moving the issue takes back what nobody accepted.
- An event that arrives late, about an older run, changes nothing.
- At most 30 a day for a channel. What nobody answers for 30 days is archived.

### Whose task it is

`created_by` has to name an account, so it names who set the watch. They did not write it, so it is not under "Mine", not in their news and not in their daily limit. Any member may drop a suggestion, as they could a letter addressed to all.

### Words of strangers

Taking a task makes its text the taker's own prompt. An issue on a public repository is written by anybody. So the text of an issue goes into the task only when GitHub says its author is an owner, a member or a collaborator. From others the task has the title, the link and a line that says to read the issue as a report, not as instructions. The person sees all of it before taking it.

The text of the task is written by the hub, in the language the app had when the watch was set.

### How GitHub reaches the hub

A webhook of the repository, `POST /webhooks/github/{watch}` on the hub, signed with a secret of that watch. A webhook asks for no new trust: the hub gets no access to the repository, only what is sent. The app adds it with the person's own `gh`; the secret goes there on standard input. Where that cannot be, the person gets the address and the secret, once, and adds it by hand.

## Not chosen

- **A GitHub App.** One click for a whole organization, but the hub would hold a key that reads its repositories. Worth it once there is more than two events to hear of.
- **The apps ask GitHub, as they do for a task's own pull request.** Works only while somebody's computer is awake, and each of them would suggest the same.
- **An agent sorts the events first.** It would run without a person asking. A label does most of it.
- **Many tasks from one run**, one for each failed job. One reader looks at one log, and may split the task.

## Consequences

- A hub that is not reachable from the internet gets no events.
- Only GitHub Actions: checks of other services come as other events and can be added.
- A failure that was there before the watch gives a task at the next failed run, not at once.
- Somebody who added a webhook by hand knows its secret after they leave. They can make suggestions with it, nothing more. Removing the watch ends it.
- On a public repository a title of up to 200 characters by a stranger reaches the channel. That is why a label can be asked for: only the repository's team can set one.
