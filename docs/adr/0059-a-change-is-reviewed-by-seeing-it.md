# ADR 0059: a change is reviewed by seeing it, in Plural

Status: proposed. For a release after 0.4.15; nothing of it is built. Adds a step to the review of ADR 0058; builds on the preview a session already has.

## Context

When a task of a shared project changes what people see, a pull request shows its reviewer lines of code. To see the page they stop their own work, fetch the branch, install and start it. Most do not, and approve the lines.

Plural has parts of the answer. A session shows a dev server or a site beside the chat, to everyone in it, and somebody can pick an element there and ask the agent about it. What is missing for a review:

- The preview belongs to the session. A colleague has to join it, and one admitted through the hub gets no link to the host's computer until they may write (ADR 0025).
- It works while the author's computer is awake.
- Nothing says what changed or where to look.
- Every preview on one relay shares one web address, so pages of different sessions can read each other's storage.

## Decision

### One screen

A task in `review` has a **"Look"** button for every member. It opens the page on one side and, on the other:

- **what changed**, in a few lines a person can read, and why;
- **where to look**: up to eight stops, each a path, a sentence, and a screen size if it matters. Pressing one takes the page there;
- **before and after**: a picture of each stop from the base and from the branch;
- the pull request, its checks and its files, by link.

At the bottom: **"Looks good"** and **"Needs changes"**.

### The description

The taker's agent drafts it from the diff and the task when the person presses "Send for review" (ADR 0058). **The person reads and edits it, and it goes out with their click.** It is also the pull request's text, so nobody writes it twice. It names the commit it was written for; after another push it says "written for an earlier version" until it is sent again.

A task that changes nothing visible has the description alone, with no empty preview.

### Where the page comes from

The first of these that there is; the reviewer sees which one, and may choose another:

| | from | works when the author is away | cost |
|---|---|---|---|
| 1 | **the pull request's own preview deployment**, if the team has one (Vercel, Netlify and others report its address to GitHub) | yes | none; built from the pushed commit |
| 2 | **the author's computer**, live, through the relay | no | the author allows it for this task |
| 3 | **the reviewer's own computer**: the branch in a worktree of its own, started there | yes | the setup of ADR 0058, and running a colleague's code |
| 4 | **the pictures** | yes | none |

- **We host no builds.** The pictures are what is always there; a team that wants a live page at any hour has 1 or 3.
- A preview deployment often asks for a sign-in or forbids being shown inside another page. Then "Open in the browser" stands in its place, and the description stays in Plural. We do not work around the sign-in.
- 2 is what the author's worktree holds now, which may be more than was pushed. The screen says "live, with changes not pushed yet" when it is.
- 3 asks first, naming the author and the command, as for anything from a colleague that runs. It is never started by opening the screen.

### Seeing the author's computer

This is a new, narrower right than joining the session. It amends ADR 0025 for this case only:

- **The author turns it on for one task**, when sending for review or later. It ends with the review, or when they stop it, and it never opens the session, its chat or its files.
- **It is for members of the organization**, each with a link of their own, checked with the hub when it is opened and again while it is open.
- **Looking only.** Pages are read; what would send or change something is refused, as for a viewer today. Clicking through menus works; signing in or saving a form does not. The author may let one person try it fully, and is told that this person then acts in their local copy, with its data.
- **What the page shows is what the author's computer has**: a local database with real customers is seen by the reviewer. The author is told this before the first time in each repository.
- **Each review gets a web address of its own,** apart from every other preview. Until the relay can do that, 2 is not offered: today's shared address is fit for people who joined one session, not for a whole team.

### The pictures

Taken by the app on the author's computer at "Send for review": for each stop, one from the branch and one from the base in a second worktree, when the base starts. Without a base there is only "after", and it says so. The author sees them before they leave the computer, and can drop any. They go to the hub with the task and are deleted with it. On the hub this is the first thing from the inside of a repository's work, so an organization can turn pictures off.

### Saying what is wrong

- **A comment is put on the page itself**: the reviewer picks an element, as in the preview today, and writes. The comment keeps the stop, the element, the screen size, the commit and a picture. On a preview deployment, where we cannot reach into the page, it is put on a picture instead.
- **"Needs changes" sends the comments to the author's thread as one draft prompt.** The author reads it and sends it. It is never run by itself: it is a colleague's text, and the page's own text around the element is quoted, not obeyed.
- After the next push the reviewer sees which comments the author marked as done, and the same stops again.

### What "Looks good" is

An opinion in Plural, with the person's name and the commit they saw. It does not approve the pull request on GitHub, does not merge and does not close the task. A push after it shows "changed since". Whether the button may also approve on GitHub, with the reviewer's own sign-in, is left open.

## Consequences

- A designer or a product manager can review with no clone and no GitHub account, when 1, 2 or the pictures are there.
- Only a web page is covered. For a phone or desktop app there are the description and pictures the author adds.
- Pictures of animated or random pages differ for no reason. They are shown side by side, and nothing is computed from the difference.
- Hot reload does not reach the reviewer through the relay, which passes no WebSocket: they press "Reload", and are told when there is something new.
- The relay needs a wildcard address and certificate. Self-hosted relays need one too, or go without 2.

## Alternatives

- **Only a link to the preview deployment.** Cheap, and it is the first slice; but many teams have none, and it says nothing about what changed.
- **Inviting the reviewer into the session.** Works today and stays possible. It opens the whole conversation for the sake of one page.
- **Building and hosting every branch ourselves.** Always on, but it is our cloud running customers' code, with their secrets for the build. Refused here, as in ADR 0056.
- **A recording instead of a page.** Good for a flow; may be added to the stops later. Nobody can click in it.
- **The agent reviews the page and approves.** It may look first and write comments; the opinion is a person's.

## Plan

After slices 1 to 4 of ADR 0057. Each is useful alone:

| slice | what | done when |
|---|---|---|
| R1 | the description and stops, written at "Send for review"; the preview deployment found from the pull request; "Looks good", "Needs changes" | a colleague reviews a real change without fetching the branch |
| R2 | pictures before and after | the same with the author's computer off and no deployment |
| R3 | comments on the page and on a picture, into the author's thread as a draft | a test that a comment is never sent to an agent without the author |
| R4 | live from the author's computer, on an address of its own | tests that a person outside the organization, a stopped review and a request that writes are refused, and that two reviews cannot read each other's storage |
| R5 | the reviewer's own computer | the command is shown and approved before anything runs |

## Open

- How the relay gives each review its own address, and what that costs on a self-hosted one.
- Whether "Looks good" may also approve on GitHub.
- How stops behind a sign-in are pictured: the author's own browser session in the preview, or by hand.
- How long pictures are kept after the task is done.
