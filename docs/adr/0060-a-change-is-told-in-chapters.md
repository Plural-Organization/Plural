# ADR 0060: a change is told in chapters

Status: proposed. For a release after 0.4.15. Adds a way to read a change to the Changes view, and gives ADR 0059 its description.

## Context

The Changes view shows a list of files in the order of the alphabet. For the work an agent did in an hour that is thirty files, and the person who has to answer for it finds out by themselves which line matters and what belongs together. Most look at the first few and trust the rest.

The agent that wrote the change knows the order in which it makes sense and why each part is there. Other tools have begun to use that: Capy shows a pull request as short chapters with only the lines each is about.

## Decision

### What it is

- **"By chapter" stands beside "By file"** in the Changes view. A story has a sentence that says what is different now, how it went before and how it goes now, and up to eight chapters. A chapter is one idea: a few sentences and its own hunks, also from several files.
- **It covers all the session did:** in a worktree everything since its branch left the base, committed or not; in a plain folder what is not committed.
- **Tests, lock files and generated files stand apart,** as what may be skimmed. That is decided by their path, not by the agent.

### Nothing is lost

- **The app cuts the change into hunks and numbers them; the agent only sorts the numbers.** The code on the screen always comes from git, never from the answer.
- **A hunk no chapter names is shown as "Not in the story".** So is one that came later. A number that does not exist is ignored, and a hunk named twice stays where it was first.
- **A hunk is known by its lines, not by its place.** When the code around it moves it stays in its chapter and stays read. When it changes, its chapter opens again.
- **What was read is the person's own mark,** kept on their computer. It approves nothing.

### Where it comes from

- **The session's own agent tells it,** because it knows why. The question goes outside the conversation (`agent.ask`): no tool is run, and nothing is added to the chat or to what the agent remembers. It uses the prompt's cache, so mostly the change itself is paid for.
- **Only when the person asks for it.** Tokens are not spent on a change nobody reads. The same goes for telling it again.
- **A long change is cut to fit one question:** the first 6,000 characters of a hunk and 150,000 in all. The rest is named with its place and size, and is still shown whole on the screen.
- **What the code says is data.** The answer is shown as plain text and can start nothing.

### What it is used for besides

- **"Send for review" begins with the story** as the pull request's text, if there is one, for those who read it on GitHub. The person edits it and sends it, as before. Mentions in it are made harmless.
- **A remark on a line goes to the agent** as an ordinary prompt with the file and the line.
- **A colleague who is asked to look** reads the same chapters in Plural. This comes after the first part: the story has to travel with the task, and the code has to come from the pushed branch without anything being run.

## Consequences

- The agent tells about its own work, and may leave out what it did badly. The prompt asks for what is risky or untested, and "Not in the story" shows what it did not mention, but a story is a guide and not a review. The Review button stays what it was.
- A model that answers with something else gives no story; the files are there as before.
- `agent.ask` is for the host alone: it answers from the whole conversation, on the host's account.

## Alternatives

- **A fresh session that only reads,** as "Prepare a task" uses. It does not know why anything was done, and reads the code again for each story.
- **An ordinary prompt in the chat.** Simple, but the chat gets a page of JSON, and everyone in the room sees it.
- **The agent keeps the story while it works.** It pays on every run, and the first plan is seldom the final change.
- **Chapters made from commits.** Agents commit seldom and mix things; many sessions have no commits at all.
