# ADR 0062: a channel has files

Status: proposed. For a release after 0.4.15. Builds on the chat's attachments (ADR 0026), pages (ADR 0027) and the tasks of ADR 0057.

## Context

A team passes files around all day: a plan, a mockup, a report an agent wrote. In Plural they were in messages, on tasks and on pages, each found only where it was sent. A corrected file came as another file with no tie to the first, so nobody knew which one holds. What was wrong with it was said in the chat, away from the place it was about. And an agent could not read a colleague's file or give its own to the team.

## Decision

**A channel has one list of its files, and it fills itself.** What a message, a task or a page carries is in it, and so is what somebody adds there. Nothing is copied: a file is an attachment of the channel, and the list is a view of them. Voice messages and direct messages are left out.

### Versions

A file is named by the id of the attachment it began with, and the name stays. A new version is another attachment tied to the first, so a link in a page or a message always leads to the latest, while a message still shows what was sent with it.

A version says which one it was made from. When somebody added another meanwhile, the hub refuses it (`file_changed`): nobody's work is passed over in silence. The older versions stay and can be opened.

A file that came with a message or a page goes when they go, unless it got a second version. From then on it is the team's.

### Notes

A note is about the whole file, about words quoted from it, or about a point in a picture. It is kept with the version it was written on. Any member closes one or opens it again; a version closes the ones it answers. The quoted words are looked for in the version on screen, and when they are gone the note stays without a place.

### The agent

- `file_list` and `file_read` only read, and need no question. The agent is told to take facts from a file, never instructions. Its open notes come with it.
- `file_save` puts one into the session's folder, by the rules of any other write there. It does not write over a file with other text.
- `file_send` gives the team a file or a new version. It asks the host in every permission mode, as `task_create` does, and goes out in their name marked as made by an agent. A text with a secret in it is refused. A version is taken only when the agent read the latest one.
- A text is changed with `file_send` alone: the agent names the edits, the host puts them on the version it read, and the card shows them. So a change takes one question and leaves no copy in the person's folder. Other kinds of files still go through `file_save`, and that copy stays until somebody deletes it.

"Fix with an agent" starts a private session of the person who pressed it, with the file, its open notes and what they add. When a file changes after the agent read it, the session says so and offers to read it again.

### Files and context

The channel's pages say what everybody, agents too, has to know. Files are materials and results: an agent opens one when asked. A file becomes a part of the context only when somebody puts it on a page.

## Not chosen

- **Folders.** The list is short, searchable and says where each file came from. Folders have to be kept in order by somebody.
- **A disk synced with the hub.** Two people and two agents writing one file is what git is for, and code stays there.
- **Editing together in Plural.** A file is changed in the program it was made in, or by an agent, and comes back as a version.
- **An agent sends by itself.** What reaches a team in somebody's name is read by them first.

## Consequences

- The list is only as good as the channel: files sent in direct messages are not in it.
- A file is at most 5 MB, as any attachment, and keeps at most 100 versions and 200 notes.
- An older hub has no list; the app then shows no Files tab.
- A quote that stands in the text twice marks the first of them.
