# ADR 0032: v1 teams removed; their tools work in organizations

Status: accepted (2026-12-08)

Supersedes ADR 0007 and ADR 0016.

## Context

ADR 0021 renames the team to the organization, drops self-hosting and carries no v1 support over.
Organizations, channels and shared rooms now live in the hub (ADR 0023 to 0031). v1 teams are
still in the code beside them: a directory on the relay, member certificates, team presence, the
`plural team` commands, a team picker in the app and the desktop bridge behind it, `--team-id`
for a room, and `TeamProof` in `session.hello`.

"Team" also names pieces that already belong to organizations: `team_context` (ADR 0027) and team
skills (ADR 0031). Those stay; only their names may change.

Four things a v1 team gives a room have to keep working, or be dropped on purpose:

| v1 | In an organization |
| --- | --- |
| `ask_session`: the team's other sessions, listed by the relay, joined with a team proof | The rooms shown in the channels the host's owner can see, listed by the hub, joined with a room pass (ADR 0025). `peer.ask` inside the room does not change. |
| Team admission | Hub admission (ADR 0025), already in place. |
| Team presence: a session's status on the relay | The room's card in the hub, already published. |
| Conflict warnings: files a teammate's session changed lately, from team presence | Nothing yet. |

## Decision

- v1 teams are removed from the relay, the host, the CLI, the clients and the app.
- `ask_session` lists the shared rooms of the host's organizations from the hub and joins one
  with a room pass, as the app does. A room shown in no channel has no `ask_session`. The ask goes
  to the owner's inbox, and waits for what they answer (ADR 0026), when the hub has one.
- Conflict warnings are dropped. They come back when a room's heartbeat to the hub carries the
  files it changed lately; that is a change to the hub contract and to the hub.
- `BriefingSharing.TEAM` keeps its value `"team"` on the wire and in saved rooms. It now means the
  people of the room's organization, and the app calls it that.
- The terminal client stays; only its team code goes. Removing it is separate work (ADR 0021).
- The relay stops serving `/teams` only after a release of the clients without teams, so no
  supported client asks it for a team.
- `team_context` and team skills are renamed last, in code only: their names on the wire stay.

## Order

Each step is its own change and leaves every test passing.

1. Shared pieces leave the team code without any change in behaviour: the nonce and time of a
   signed join move to the hub client, and a room's status moves to the hub presence.
2. `ask_session` in organizations, tested with two hosts and the fake hub.
3. Nothing starts a team any more: the daemon's `team`, the desktop's team bridge, the team
   picker and dialog, and the host's team path.
4. The team code goes: relay routes, directory and presence, `plural team`, the host's team
   modules and conflict board, `TeamProof`, the clients' team code, the team signing vectors and
   their tests. Join signing for room passes keeps its vectors.
5. The organization pieces still named "team" are renamed.

## Consequences

- Someone in a v1 team loses it with the release that drops teams, as ADR 0021 says. Their
  sessions keep working as plain rooms; an organization replaces the team.
- An old client that sends `session.hello.team` is not refused for it: the field is ignored, and
  the room lets it in only as it would let in anyone else.
- The accounts service's ticket audience for the team directory is removed after the relay stops
  serving `/teams`.
- Until conflict warnings return, two agents changing one file in different rooms are not warned.
