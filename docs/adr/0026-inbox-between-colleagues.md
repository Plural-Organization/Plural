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
an item nobody has acted on yet (`new`, `seen` or `snoozed`; the sender is not told that it was snoozed).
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
| In a new room | a new room in the channel, seeded with the sender's attachments as pulled context |
| Later | `snoozed` until a time |
| Answer | the addressee writes the reply themselves |
| Check and answer | the addressee's own agent studies the question read-only and drafts a reply; the person edits and sends |
| Decline or pass on | refuse with a reason, or send a copy to a third member, who sees the original sender |

Defaults: a free room gets "Now", a running one "After the current run", no room "In a new room". Nothing
happens before the person chooses, unless they set a rule for a sender ("from this person straight to the
queue", "answer read-only `ask` with my agent"). Rules are kept on the addressee's host, not on the hub,
and a rule never applies to `task` or `review`.

### What a colleague's task may do

This is the part that must not be weakened.

- A prompt made from an item is a prompt of a **guest** in the addressee's room, under the addressee's
  policy and approvals (ADR 0004, `core/provenance.py`). Rules that auto-allow writes or commands do
  not apply to a run it starts or joins, and neither does danger mode. The item gets its own provenance source, `inbox`, so the log and the UI
  say where the prompt came from and who sent it.
- The agent starts on an item only after the person acts on it (or a rule they set for `message` and
  `ask`). Opening a card, or the hub delivering it, never starts a run.
- "Check and answer" runs with the read-only tool set of plan mode. The draft is shown; sending it is
  the person's action, not the agent's.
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

v1 teams are gone (ADR 0032), and `ask_session` now asks the other rooms of the organization with
`peer.ask`. The agent keeps it for a question a running room can answer; `ask_colleague` is for a person.
Folding `peer.ask` into the inbox, and removing the command and the tool, comes after the inbox works on the
real hub. `PeerAsked` stays in the log schema so old sessions read.
Teammate delegation (`teammate`) keeps its own flow in v2.0; a `task` item is the way to ask a person.

## Consequences

- The hub gets a table, a migration, six use cases and three routes; the private backend repository
  and the fake hub in this one change together. The wire models are written first (ADR 0024).
- A colleague can fill someone's inbox. The limits above are the only brake, so they ship with the first
  version.
- Storing text on the hub widens what a hub breach exposes. The privacy copy, the retention and the
  deletion on leaving are part of the feature.

## Open questions

- Whether an item that carries the sender's room context marks the receiving conversation as shared
  the way `add_notes` does today. It is the same question as pull (handoff, C4) and needs the owner's
  decision before the "In a new room" action ships.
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
6. The backend in `accounts`; then removal of `peer.ask`.
