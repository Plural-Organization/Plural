# ADR 0033: Plural in the chat

Status: accepted (2026-12-08)

## Context

Stage 4 of the plan for organization context: people mention `@Plural` in a channel, a topic or
a direct chat and get an answer there. Open decision 10 asked how much of the chat it reads,
decision 11 where it runs, decision 12 whether it may ask private sessions.

## Decision

- Plural has one account id, `a_plural`, in no organization. A message mentioning it starts an
  answer; the answer is a reply to that message, in the same channel or topic.
- It runs on the hub, with the organization's own model key (decision 11). Owners and admins set
  the provider, the model and the key; the key is written, never read back. Without a key the
  hub says how to set it up. The organization can turn Plural off; then it stays quiet.
- It reads the topic's messages and the channel's last 50 (decision 10), the pinned context of
  the organization and the channel, searches and opens the rest of the context, and calls the
  channel's shared connectors on behalf of the person who asked. Personal connectors are not
  used: they need their owner's yes in a room.
- Its answer carries `grounds`: the messages and context pages it cites (`[m:id]`, `[c:id]` in
  the model's text, checked against what it was shown and removed from the body) and the
  connector calls it made. A connector call from the chat is logged with no room.
- In a direct chat it answers only there; nothing of the chat leaves it.

### Asking people and sessions (stage 4.2)

- `search_chat` finds older messages of the channel, `list_rooms` lists the channel's sessions the
  asker may see.
- `ask_user(person, question)` posts the question in the thread, mentioning the person. Their
  reply to that message (no one else's) brings Plural back to answer.
- `ask_session(room, question)` queues a `RoomQuestion` for the room. Its host takes it every five
  seconds and puts it through the path another session's ask takes: the owner lets it in, unless
  the room is open and its owner lets the team ask (decision 12). A room the asker may not enter
  is not asked: Plural is told to ask its owner instead. The agent's last message goes back to
  the hub, and Plural answers in the thread with it. A question the owner turns down is told too.
- The question runs in the room as a guest's prompt from the person who asked Plural
  (`p_hub_<account>`, viewer role), never with the host's trust: what it writes or runs waits for
  the owner as any guest's would, folders outside the workspace are asked for, the guest budget
  applies, and connectors answer as that person. In danger mode the owner always lets it in by
  hand.
- Plural waits ten minutes for a session or a person. Then the question expires (`expired`), the
  host takes down the owner's card for it, and Plural answers with what it has, saying who did not
  answer. A person may answer as a reply or as their next message in the same thread.
- The person who asked joins the room's records by name, never connected, so the owner's cards
  name them.
- @Plural is offered in the mention list only while it answers: on, with a model key.
- While it waits Plural says whom it asked; the answer is a new message replying to the same
  question, grounded on the room or person.

## Consequences

- Every answer is paid from the organization's key.
- The fake hub answers with a scripted Plural when no key is set, so the path can be tried.
- A question waits as long as the room's owner does; nothing expires it yet.
- The real hub must add the assistant settings route, the mention hook, `grounds` and the
  room question routes.
