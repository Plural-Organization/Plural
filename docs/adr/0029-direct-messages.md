# ADR 0029: Direct messages

Status: accepted (2026-12-07)

## Context

People in an organization talk outside its channels: one to one, or a few at a time. The plan
for organization context (stage 2.2) asks for this on the same chat as channels, seen only by the
people in it. The owner decided admins never read it (open decision 9).

## Decision

- A `Conversation` belongs to an organization and lists 2 to 9 members. A group may have a name.
  Two people have one conversation: starting it again returns the one there is.
- Its chat is the channel chat. Messages, replies, reactions, edits, attachments, voice messages,
  topics and typing use the channel routes with the conversation's id, so the client needs
  nothing new beyond listing and starting conversations
  (`GET`/`POST /v1/orgs/{org}/conversations`).
- To anyone not in it, admins and owners included, a conversation does not exist: every route
  answers 404, and its events (messages, typing, topics, the conversation itself) are told only to
  its members, on the per-account events added in ADR 0028.
- A mention reaches only members of the conversation.
- Nothing from a conversation reaches a channel's context unless a member adds a message to a
  channel they pick.

## Consequences

- The sidebar has "Direct messages" under the channels, with unread marks. A new message picks
  one person or up to eight for a group.
- Leaving a conversation, renaming a group and adding people later are not built yet.
- The real hub needs the routes and per-account events before this works outside the fake.
