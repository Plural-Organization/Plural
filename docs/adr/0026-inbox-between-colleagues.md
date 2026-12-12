# ADR 0026: colleagues send each other work through an inbox on the hub

Status: proposed.

## Context

ADR 0021 gives every person an inbox that lives on the hub, and says `peer.ask` and teammate delegation
become kinds of inbox item. Nothing in the code does this yet. Today `ask_session` finds another live session
of the organization and sends it `peer.ask`; the host of that session turns it into a request inside that one
room (`PeerAsked`, `SessionState.peer_requests`). The question is lost if the room is not running, the
addressee is the room and not the person, and the answer returns only as a tool result.

The wanted flow is short. A person needs something from a colleague's session, for example how the
account handler was written. They type `/ask @colleague look at how your account handler works`. The
colleague gets a card in their inbox, wherever they are and whether or not that room runs, and handles
it in one of a few ways.

The inbox `InboxRequest` of `client/src/inbox.ts` is a different thing: it is what waits for an answer
inside one room (approvals, questions, join requests). It stays as it is. This ADR is about the person's
inbox across rooms; the code uses `InboxItem` for it, so the two names never meet.

## Decision

### An item belongs to a person

`InboxItem` has an opaque id (`itm_`), `kind`, `from` (account and, optionally, the sender's room),
`to` (account and, optionally, a room of the addressee), `text` (up to 8,000 characters), `attachments`,
`state`, `created_at`, `snoozed_until` and `result`.

| `kind` | Meaning | Waits for |
|---|---|---|
| `message` | FYI | nothing |
| `ask` | a question | an answer |
| `task` | do some work | the outcome |
| `review` | check a branch, a diff or a room | a verdict |

Sender and addressee must be members of the same organization; the hub refuses anything else with
`404`, so it does not say who exists. A person cannot send to themselves.

`attachments` are references, never content of a private room: a link to the sender's shared room, a
branch and repository name, the room card (ADR 0021), and chosen quotes of at most 4,000 characters each.
The sender's host builds the attachments and redacts them with the same pass as any upload
(`security/secrets.py`). A `private` room cannot be attached except as quotes the sender picked by hand.

### States

`new` → `seen` → one of `accepted` (put to work), `answered`, `declined`, `done`; or `snoozed` and back
to `new` at `snoozed_until`. Only the addressee changes the state, except that the sender may withdraw
an item nobody has acted on yet (`new`, `seen` or `snoozed`).
Every transition is an idempotent `POST` to `/v1/inbox/items/{item}/actions` with an `Idempotency-Key`;
replaying the same action answers with the stored result.

A `message` asks nothing: `done` puts it away from any open state and tells the sender nothing, and it
cannot be declined. A reply the hub makes (an answer, a refusal, an outcome) is a `message` that quotes the
item it answers, because the sender's inbox does not hold what they sent.

### Sending: `/ask @name`

The composer gets `/ask @name text`, and in the same way `/task`, `/review` and `/tell` (a `message`).
The name resolves among members of the organization of the current channel; an ambiguous name asks the
sender to choose. The command goes to the sender's own host, which signs the request to the hub as this
computer, so the hub can name the sender's room.

The agent gets one tool, `ask_colleague(person, text, kind)`, beside `ask_session`. It goes
through `PolicyGate` with the rule `ask`, so the human sees the exact text and addressee before anything
leaves the computer. Without the human's yes an agent cannot write to a colleague.

### Delivery

`POST /v1/inbox/items` (browser session or signed machine request, ADR 0024) creates an item and
answers `201`. `GET /v1/inbox` lists the caller's items with cursor pagination and `?state=`. New and
changed items arrive on the event stream of ADR 0024 as `inbox.item`; a client that was offline lists
the inbox once on start and reads events after that. The hub holds the item until it is resolved, so an
addressee with every computer asleep still finds it later.

Limits: 60 items a day from one sender to one person, 20 open items from one sender to one person, and
300 open items for an addressee. Past a limit the hub answers `429` with the reason. Automatic rules of
the addressee (below) are not a way around them, and passing an item on is held to the addressee limit.
The replies the hub makes (an answer, a refusal, an outcome) do not count against the sends of the one
who made them: answering must never use up the answerer's own room to write to the asker.

### What the addressee can do with a card

| Action | What happens |
|---|---|
| Now | the text goes to the room the addressee picks, as a prompt; if a run is going, ask whether to interrupt or wait |
| After the current run | the prompt is appended to `SessionState.queue` of that room |
| In a new room | a new session on this computer, in a folder the person picks, that starts the item; what the sender attached is in the prompt, under the same label as the text (see below) |
| Later | `snoozed` until a time |
| Answer | the addressee writes the reply themselves |
| Check and answer | the addressee's own agent studies the question read-only, in a session that is not running, and drafts a reply; the person edits and sends |
| Decline or pass on | refuse with a reason, or send a copy to a third member, who sees the original sender |

Defaults: a free room gets "Now", a running one "After the current run", no room "In a new room". Nothing
happens before the person chooses, unless they set a rule for a sender. A rule is one of two things:
"queue the question in my session" or "have my agent read it and draft a reply". Rules are kept in the
desktop app on the addressee's computer, not on the hub, so they act only while the app is open there; a
rule never applies to `task`, `review` or `message`, only to an `ask` that came after the rule was made, and
it sends nothing: a drafted reply waits for the person, who is told it is ready. A rule uses the session the
sender named when this computer hosts it, else the one worked in last, and never starts or ends a session;
with no session to use the item stays as it is. A queue rule takes the item on the hub first (the claim), so
a second computer with the same rule does nothing; a draft makes no claim, so two computers may both draft
and the last one kept wins.

A new session for an item is private to its owner, whoever sent it, and never ends another session to make
room: when the computer hosts as many as it can, the person is told to end one. It is a decision of the
person each time, never of a rule.

### What a colleague's task may do

This is the part that must not be weakened.

- A prompt made from an item is a prompt of a **guest** in the addressee's room, under the addressee's
  policy and approvals (ADR 0004, `core/provenance.py`). Rules that auto-allow writes or commands do
  not apply to a run it starts or joins, and neither does danger mode. The item gets its own provenance source, `inbox`, so the log and the UI
  say where the prompt came from and who sent it.
- The agent starts on an item only after the person acts on it (or a rule they set for an `ask`, which only queues it or drafts a reply). Opening a card, or the hub delivering it, never starts a run.
- "Check and answer" runs with `Provenance.read_only`, not plan mode: every tool that is not read-only
  is denied before any rule or mode, with no question to anyone, including `ask_colleague`,
  `ask_session` and MCP tools; the flag stays on for whatever joins the run. Plan mode would let a
  rule-allowed command through, and the guest taint would turn the rest into an approval nobody is there
  to answer. The host refuses a draft while the room has a run, so it never makes a person's own run
  read-only. The draft is shown; sending it is the person's action, not the agent's.
- The text of an item and its attachments are untrusted input to the addressee's agent, like a pulled
  briefing: they arrive wrapped and labelled, with the warning of `agent/prompts/briefing_note.md`.
- The result goes back as an item of kind `message` to the sender, and as the result of the tool when
  an agent asked. It carries the addressee's text, never the log of their room.

### What the hub stores and for how long

Item text and attachments are stored on the hub, because delivery to a sleeping computer needs it. That
is new: so far the hub held only records of shared rooms. The sender is told before the first send in a
session that the text goes to the hub. Resolved items are deleted after 30 days; open ones after 90. When
an account leaves an organization, items to and from it in that organization are deleted. Organization
admins cannot read other people's items, and the hub writes no item text to logs or audit events.

### Moving off `peer.ask`

v1 teams are gone (ADR 0032), and `ask_session` asked the other rooms of the organization with
`peer.ask`, which the room's host let in and the room's agent answered at once. `ask_session` now puts an
`ask` in the inbox of the room's owner, addressed to that room (`to_room`), and waits for their answer: the
hub tells the sender what the addressee answers or declines as an item with `reply_to` set to the ask, and the
tool finds it by that. Nothing runs on the other side until the person chooses, which is the point and the
cost: a shared room no longer answers by itself, and the answer takes as long as the person does (a run
waits up to four hours, then ends with a note that the answer will come to the sender's inbox). A stopped run
withdraws its ask. A hub that has no inbox answers the inbox routes with 404 or 405; the ask then goes to the
room with `peer.ask` as before, so a newer host works with an older hub. The `peer.ask` command, its
handler and `PeerAsked` stay for that fallback and for hosts that are older than this one; they are removed
once no hub is without an inbox. A decline reaches the asker as the text of the reply, which it cannot tell
from an answer (shortcut: add a `state` to the reply if agents need to).
Teammate delegation (`teammate`) keeps its own flow in v2.0; a `task` item is the way to ask a person.

### Addendum: asking without waiting, and handing work over (2026-12-12)

A person often needs something from a colleague who is away: the state of their branch, what is left,
why something was decided. Their session is not running, so `ask_session` has nothing to ask, and
nobody should wait in the room for the answer. Decided with the team:

- **Not waiting is the default.** `ask_colleague` sends and returns at once; the answer reaches the
  sender's inbox. `/handoff @name <what>` sends one from the composer. `ask_session` still waits, and says so: it is for a session that runs and an answer
  needed in this run. When the label names no running session, its error points the agent to
  `ask_colleague`.
- **`handoff` is its own kind**: "hand your work over so I can go on". Its card offers the draft first,
  and the draft uses its own instruction (`inbox_handoff_note`): the repository, the branch and its
  base, whether everything is pushed (said at the top when it is not), done, in progress and left, open
  questions, how to check it. The draft is read-only like any draft, so it cannot commit or push:
  pushing is the addressee's own act, outside the draft. The instruction is chosen by the host from
  `InboxStart.kind` and travels as `Provenance.handoff`; the item's text never chooses it. A hub that
  does not know the kind answers `422`, and the host sends it again as a `task` that says what it is.
- **An answer goes on only by a button.** On a colleague's answer (a `message` with `reply_to`),
  "Continue with this" lets the person pick one of their sessions or a new one; the answer goes there as
  an `inbox.start` prompt attributed to the colleague, under the person's approvals, and the item is
  done. No rule turns an answer into a prompt by itself: it is a colleague's text, untrusted like the
  item.
- **The sender follows what they sent.** `GET /v1/inbox/sent` lists it with its state, so the bell's
  Work tab shows "Waiting on colleagues" with a way to withdraw. A snooze is the addressee's business:
  the sender sees it as seen.

## Consequences

- The hub gets a table, a migration, six use cases and three routes; the private backend repository
  and the fake hub in this one change together. The wire models are written first (ADR 0024).
- A colleague can fill someone's inbox. The limits above are the only brake, so they ship with the first
  version.
- Storing text on the hub widens what a hub breach exposes. The privacy copy, the retention and the
  deletion on leaving are part of the feature.

## Open questions

- Whether an item that carries the sender's room context marks the receiving conversation as shared
  the way `add_notes` does today. Decided for now: it does not. What came with the item is text in the
  prompt, a new session is private, and sharing one is the person's own act as for any session.
- Whether the hub pushes (mobile and desktop notifications) in the first version, or the app only
  shows a counter.
- Whether a `review` item needs a typed verdict (`approve`, `changes`, `comment`) or free text.

## Slices

1. Models in `src/plural/protocol/hub.py`, schema, TS types, `docs/protocol.md`.
2. Fake hub and `client/src/hub/` operations, with a two-account contract test: delivery to an offline
   addressee, no delivery outside the organization, limits.
3. Host: the action handlers, provenance `inbox`, the queue and the read-only draft. The test that a task
   gets no auto-approval for writes or commands is required.
4. The `/ask` family of commands and `ask_colleague`.
5. App: the right panel and the card.
6. The backend in `accounts`; then moving `ask_session` into the inbox (done, with the fallback above)
   and, once every hub has an inbox, removal of `peer.ask`.
