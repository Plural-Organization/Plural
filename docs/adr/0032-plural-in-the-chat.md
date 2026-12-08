# ADR 0032: Plural in the chat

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

## Consequences

- Every answer is paid from the organization's key.
- The fake hub answers with a scripted Plural when no key is set, so the path can be tried.
- The real hub must add the assistant settings route, the mention hook and `grounds`.
