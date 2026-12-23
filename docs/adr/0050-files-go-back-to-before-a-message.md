# ADR 0050: files go back to how they were before a message

Status: accepted

## Context

An agent that went the wrong way leaves changes in many files. Git can discard them only back to the last commit, together with the person's own uncommitted work. Claude Code keeps the files its tools change and can go back to any prompt; people use it to let the agent try things.

## Decision

- **What a file held is kept before the agent writes it**, by the file tools (`edit`, `multi_edit`, `write`) and under the prompt being worked on: the last one the agent was given, so a message sent into a run has changes of its own. Contents are stored once by their hash in `checkpoints/<room>` of the host's data folder, readable by the host's user only. They are never sent to the room.
- **Going back is per message and for the host only**, and not while the agent works.
- **A change is noted once it is made.** What the file holds is kept, the file is written, then the change is noted with what it found and what it left. A write that fails leaves no note; if the computer goes down in between, the old contents are there and the file is left alone. A stop waits for the write it comes in.
- **A file someone else changed is left alone and named.** Several people work in one folder: a file goes back only when it holds exactly what the agent last wrote, and only when nobody else wrote it between two changes of the agent. A change that found something other than what the last one left says somebody did. Their text is in every version since, so the file stays whole as it is, unless they had themselves put back what it would go back to. Going back to a message after their change still works.
- **A command the agent runs is somebody else here**: a formatter that rewrites the file after each edit makes such a break, and the file is left at what it holds now.
- **A link in the file's place, and a file above 5 MB**, which is not kept, are left alone too.
- **Going back is itself a change that is kept**, so a later one starts from what is really there.
- **The conversation stays, and the agent is told** which files went back, also after a restart. To leave the conversation behind too there is "Branch from here".
- **A hundred messages with changes are kept.** Older ones go when the session is opened again, all of them when it is deleted. Going back to a message older than the oldest kept is refused, not done halfway.
- **A message keeps each file once**, as it was before the message's first change of it: nothing goes back to between two changes of one message. So what a message keeps does not grow with how often it edits a file.
- **What is damaged is not trusted.** A line cut when the computer went down is skipped, and contents that no longer have their hash count as not kept.

## What this does not do

- Changes made by shell commands are not seen. The dialog says so.
- A branch of a session, and a session handed to another computer, start without earlier versions, and know it: a message from before that is refused.
- A failure to keep a version does not stop the agent; that file is then left as it is and named.
- The button stands where the app sees a file tool among the calls. Files written only by a sub-agent or by code in `run_code` go back with the rest, but do not bring the button by themselves.
