# ADR 0064: the agent runs the app when asked

Status: proposed. For a release after 0.4.15. Builds on the tools of ADR 0057 (tasks), ADR 0062 (files) and the app's panel.

## Context

A person writes "open the terminal", "close t12", "tell the channel the build is green". The agent could add a task or send a file, but most of Plural was out of its reach: it did not know the app has a terminal, could not move a task it had made, and answered that it is only a coding agent. Every feature had to be found by hand.

## Decision

**What a person can do in Plural, they can ask their agent for, in their own words.** There are three kinds of things, and each has its own rule.

### To show something

`open_in_plural` opens a part of the app on the host's screen: a tab of the panel, a file, the invite menu, a task, a channel's files, the inbox, the settings. It only shows, so it asks nobody. The host sends `app.asked` to the host's own apps and to no one else. The app opens it when that session is on screen, and drops a request older than two minutes, so nobody is thrown somewhere by an old one.

### To act for the person

`task_change`, `file_note`, `channel_send` and `inbox_answer` do what others see as the person's own. Each asks the host in every permission mode, with no "always" and never an approver. The card says in words what happens, to whom, and shows the whole text. A call with an argument the app does not know is shown raw.

`inbox_list` reads the person's inbox, which is theirs alone, while a session may be read by others. It is refused as soon as anybody else is or was in the session.

### What stays a person's click

The agent opens the place, and the person presses the button:

- taking a task, sending work for review, inviting somebody;
- letting people in, who may write or approve, trusting somebody;
- the permission mode and the rules;
- handing over the host, merging, resetting links, deleting for good.

These decide who else gets power here, or cannot be undone. A model that was talked into one of them by a text it read would do harm that a card, answered in a hurry, does not stop.

### Whose words count

Only a run the host started may use these tools. A guest's prompt, a proposal the host approved, a colleague's item from the inbox, and a trusted guest are refused in every mode: their words neither move the host's screen nor speak in the host's name.

### How the model finds them

Only `open_in_plural` is always declared; the others are found when needed. The search over tools knows Latin letters only, so a person writing in Russian would find nothing. The guideline of `open_in_plural` therefore names the others.

## Not chosen

- **One tool that clicks through the app.** It would do whatever the person can, also what is listed above as theirs.
- **Giving the agent the buttons with a question before each.** Asked often enough, people press yes. For what gives power to others, the place to decide is the app's own window.
- **Slash commands for each.** They have to be learned; the point is not to.

## Consequences

- An older app does not know `app.asked` and ignores it. The agent is told that the app was asked, not that it opened.
- A new part of the app is not reachable by asking until it has a place in `AppPlace`.
- A session on a server or in a browser has no terminal, files or changes on this side; the app says so.
