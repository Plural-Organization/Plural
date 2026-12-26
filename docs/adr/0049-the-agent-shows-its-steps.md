# ADR 0049: the agent shows its steps, and a summary does not lose what is open

Status: accepted

## Context

Work of ten minutes looked like a stream of commands: neither the people in the room nor the agent, after its conversation had been summarized, could say what was done and what was left. The published tools of Claude Code have a task list for this, and its compaction reminds the agent of what still runs.

## Decision

- **One tool, `steps`, with the whole list each time.** There is no tool to add, change or read one step: a list of up to thirty short lines is cheap to repeat, and cannot drift from what the agent thinks it is.
- **It is state of the session** (`SessionState.steps`), so everyone sees it, also someone who joins later or opens the session after a restart. The calls themselves are left out of the chat.
- **A list is for long work with parts** (made narrower 2026-12-26): three or more that each end in a result, or several requests at once. Looking around and giving the answer are not steps. The list does not replace words: in long work the agent also says in a sentence or two what came out of each part.
- **It asks nobody.** It changes nothing of the person's.
- **A done list goes with the next run.** One with steps left stays until the agent changes it.
- **The agent is asked for a list that fell behind** (added 2026-12-26). Models often send the list once and answer without ticking anything off, and the room then saw "0 of 4" under a finished answer. After eight rounds of tool calls without a change the agent is reminded of its list. When a run that used tools has answered with steps left, one more model call asks for the list as it stands; only `steps` runs in it and its words are not shown. A full answer sent beside a finished list ends the run, as one more call would only repeat it in short. The host never ticks a step itself: it cannot know what was done, so a list the agent leaves open stays open.
- **A summary ends with what is open**, written by the host and not by the model: the steps, and the commands still running with a word not to start them again. The next summary replaces it.
- **Sub-agents have no list.** They answer to the agent, not to the room.

## What was looked at and not taken

- **An edit of a file that changed since it was read.** Claude Code applies it when the text still matches. Here several people work in one folder, so the agent reads what a teammate wrote first. A miss by indentation now says on which lines the text is.
- **Tools for creating, updating and assigning single tasks.** They serve teams of agents; here the people are the team.
