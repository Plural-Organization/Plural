# ADR 0028: Private rooms, entered by the owner's yes

Status: accepted (2026-12-07)

## Context

Under ADR 0025 anyone in a channel may join any room shared there. Some work is not for the
whole channel: a security fix, a customer's data, a half-formed idea. Taking the room off the hub
hides it, but then colleagues cannot even find it to ask. The plan for organization context
(stage 2) asks for a middle ground. The owner chose that a private room stays listed and is
entered on request (open decision 8).

## Decision

- A shared room has `visibility`, `open` (the default) or `private`. Only its owner changes it,
  from any of their computers. A host that shares the room again after a restart sends no
  visibility, and the hub keeps what the room had.
- A private room is listed in its channel with its title, owner, status and activity. Each
  reader gets `entry`: `owner`, `allowed`, `asked` or `none`. Only the owner gets `allowed`, the
  list of who was let in.
- The hub gives a room pass for a private room only to its owner and to who is allowed. Its
  answer to the host's access check (`RoomAccess`) leaves out everyone else, so someone the owner
  removes is put out at the host's next check.
- A member asks to come in with an optional note (`POST .../requests`). The owner lets them in
  (`PUT .../people/{account}`) or says no (`DELETE .../people/{account}`). The owner may also let
  people in without being asked, and remove them later.
- A request, and its answer, is an event told only to the owner and the person who asked. The
  event stream now carries events for some accounts only. Direct messages (stage 2.2) use the
  same thing.
- `GET /v1/orgs/{org}/room-requests` lists what waits: asks into the reader's rooms, and the
  reader's own asks not yet answered.

## Consequences

- The sidebar shows a lock on a private room and "ask to join" to who may not open it. The owner
  sees how many people are asking, on the room and on its folded channel.
- Admins have no say over who enters someone else's private room. They can still remove the room
  from the channel.
- The real hub needs the same routes and per-account events before this works outside the fake.

## Addendum: hidden rooms (2026-12-07)

The owner asked for rooms the rest of the organization does not see at all. `visibility` gains
`hidden`. Such a room is listed only to its owner and to who they let in. To anyone else, admins
included, every route for it answers 404 as if it did not exist: the list, the pass, asking to
join, archiving and removal. Nobody can ask into a hidden room; the owner adds people.
