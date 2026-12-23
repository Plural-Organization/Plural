# ADR 0025: a member joins a shared room with a pass from the hub

Status: proposed.

## Context

ADR 0021 says a member of an organization sees every shared room and can join it. The hub of ADR 0023
and 0024 delivers the first half only. A `SharedRoom` record has a title, a repository name, a status
and the hosting machine, but no address, and the host has no way to tell that the person at the other
end belongs to the organization. The only way in is still the room link, sent by hand.

A host admits a person by `session.hello`, which carries a token it issued, a one-time invite, the
room link or a team proof. The team proof (ADR 0007, 0016) is the closest to what is needed: a
certificate somebody the host trusts has signed, a signature by the key that certificate names over
the room's address, and a member list the host reads again so that a removal takes effect. Teams go
away in v2.

The relay asks a guest nothing: it passes frames between a guest and the room's host. It stays that
way.

## Decision

### The record says where the room is

`SharedRoom` gets `url`, the address clients open, or `null` when the room cannot be reached from
outside the host's computer. The host sends it in `PUT` and again in `PATCH` when it changes (a
resumed session may use another relay). It is the same address the host checks join proofs against.
A loopback or LAN address is never published.

The hub accepts only `wss://` addresses on relays it is configured with. A member can otherwise
publish any server as "a room" and have colleagues connect to it. A development setup configures its
own list.

### The hub signs a room pass

`POST /v1/channels/{channel}/rooms/{room}/pass` takes the public key of the device that wants in,
and answers with the pass, its expiry and the room's `url`. The caller is a browser session or a
signed machine request (ADR 0024). The hub refuses someone who is not a member (`404`), an archived
room or channel, and a room with no `url`. Being over a plan limit does not refuse it: what is shared
stays readable.

The pass is signed with the accounts key, the one hosts already fetch to check certificates, and
lasts 60 seconds. Its claims are `v`, `aud: "room"`, `room`, `channel`, `account`, `name` (the
member's name in the organization), `holder` (the public key sent), `iat` and `exp`.

A pass must never be accepted as anything else signed by that key. The claim is called `holder` and
not `key`, so it does not parse as a computer certificate, and `aud: "room"` is not a ticket
audience. Both the open verifier and the backend's get a test that says so.

### The host checks it

`session.hello` gets a `hub` field: the pass, the address, `ts`, `nonce` and a signature by the
holder key over `plural-room-join`, the address, the room, `ts` and `nonce`. The host admits when all
of this holds:

- the room is shared now, and the pass names this room and its channel;
- the pass is signed by the accounts service this computer is signed in to, and has not expired;
- the signature verifies with `holder`, the address is one of the host's own, `ts` is within a
  minute and the nonce is new;
- the host has not removed this account from the room.

The person comes in as a **viewer**, without waiting for approval: sharing the room was the consent.
The participant id is derived from the account, so one person is one participant on every device, and
the name comes from the pass, not from the client. Writing needs the host's grant, through
`access.request` as for any viewer. A role in the organization gives no rights in a room: an owner or
admin of the organization enters like anyone else. What a viewer's prompts may do after a grant stays
the host's policy for guests (ADR 0004).

### What the pass does not open

- **Writing.** The host may grant it to any member, with a contributor seat or without. The host does
  not look at billing roles. Until the grant the person writes nothing, the team chat included.
- **The preview of the host's computer.** Someone admitted by a pass gets no link to it while they are
  a viewer. It opens with the grant to write, and a link handed out ends when they are made a viewer
  again. A preview shared as a ready web address is part of the log and is seen like the rest of it.
- **Briefings.** A request waits for the host each time, unless the host set briefing sharing to `team`,
  which means the organization: then someone admitted by a pass gets theirs at once. Anyone else in the
  room waits for the host also then, as a briefing runs on the host's model and money.

The host tells these people apart by their participant id, so the rules hold after a reconnect and a
restart.

### Access ends when the hub says so

The host never works out access from member lists. It asks the hub:
`POST /v1/channels/{channel}/rooms/{room}/access` takes up to 100 account ids and answers with those
who may still be in the room. Only the machine hosting the room may ask.

The host asks every 30 seconds while people admitted by a pass are connected, and again when one of
them reconnects with a token. It asks outside the session actor's loop, so a slow hub does not stall
the room. Whoever is not in the answer is revoked and disconnected, their token with it.

- A removed member loses the room within about 30 seconds.
- A hub that cannot be reached is waited out for five minutes. After that everyone admitted by a pass
  is disconnected until the host can ask again, and no new pass holder is let in.
- A room that stops being shared (made private, deleted, archived, its channel archived, handed to
  another machine) removes everyone who came through the hub, whatever role the host gave them since.
  People invited by link stay.
- A host that removes such a participant refuses that account for the rest of the session.

### Clients

A browser asks the hub itself with its session. The desktop app asks the daemon, which signs the
request with the computer's key and forwards it; the route is added to the daemon's allowed list. In
both, the key that holds the pass is the client's own device key and never leaves it. A client asks
for a pass only when it has no token for the room.

## Consequences

- **Sharing a room shows the whole of it, past included, to every member of the organization**, new
  members too: the log with diffs and command output, attachments, the board and team chat except
  private messages. A team viewer sees the same today, but a team is usually smaller than an
  organization. The step that shares a room has to say this before it happens.
- A viewer who came through the hub is held tighter than a team viewer: no preview of the host's
  computer.
- A free guest cannot write to people in a room until the host grants writing, although the plan
  promises guests messages to people. Team chat for viewers is a separate change.
- Billing does not learn who writes in somebody else's room; no seat is taken by it.
- The hub learns who asked to enter which room, and when. It still sees nothing said in it.
- The relay is unchanged. It sees what it saw before, the pass included; a pass is useless without
  the holder's private key and works for one room for a minute.
- Joining needs the hub to be reachable; people already in a room survive an outage of up to five
  minutes. Room links keep working without the hub.
- A host older than this publishes no `url`, so its rooms are listed and cannot be joined.
- A room taken over by another host (ADR 0019) is not reported by it yet, so people who came through
  the hub are not let back in until that is built.

## Rejected

- **Publish the room link in the record.** The link lets in whoever holds it, outlives membership and
  puts a secret of the host on the server.
- **Reuse the computer certificate or a ticket as the proof.** Neither names a room or an
  organization, so the host would have to ask the hub who may enter, and a certificate shown to
  another member's host says more than that host needs.
- **A per-organization signing key and member certificates, as teams have.** Another key to store and
  rotate; the accounts key and one short pass do the same.
- **Let the relay check membership.** The relay would become a second owner of access (ADR 0023).
- **The host reads the member list and decides.** Access rules would exist in two places, and a rule
  added later (private channels) would need a new host.
- **Renew the pass on the live connection instead of asking.** It moves revocation to every client
  and lets a removed person stay as long as their last pass lasts; a short pass also means a request
  per person per minute.

## Rollout

The hub is not yet enabled for anyone, so no released client has to be served in between. Write
models reject unknown fields, so the server goes before the host.

| slice | what | where |
|---|---|---|
| 1 | `url`, the pass and access routes in the contract; the fake hub signs passes with a test key and serves it | `protocol/hub.py`, `fake_hub/`, `client/src/hub` |
| 2 | the same in the backend, with a migration adding `url`, the relay list and a rate limit | accounts |
| 3 | host publishes `url`, admits by pass, asks about access and removes people | `host/`, `protocol/commands.py` |
| 4 | client library builds the join; the daemon forwards the pass request | `client/`, `daemon/`, `engine/` |
| 5 | rooms of a channel in the app, with "Join" and the sharing warning | `app/` |

Slice 3 is done when a test shows that a member gets in as a viewer, a stranger and a replayed or
foreign pass do not, a removed member is disconnected, a room made private keeps nobody who came
through the hub, a viewer from the hub gets no preview link and loses it on demotion, and their
briefing request waits for the host unless sharing is set to `team`.

## Built

Slice 1: `protocol/hub.py` (`url` on shared rooms, the pass and access shapes, `RoomPassClaims`),
`EntitlementVerifier.room_pass`, the two routes and `/.well-known/entitlement-key` on the fake hub,
`roomPass` and `url` in `client/src/hub`.

Slice 2: in the backend, the `url` column and its migration, the pass and access routes, the list of
relays a room may be on, and a limit on `/v1` of 600 requests a minute per address.

Slice 3: the host publishes `url`, takes `session.hello.hub` (`host/hub_admission.py`), asks about
access and removes people. Settled while building it:

- The participant id is `p_hub_<account id>`.
- The host asks the hub before it lets a pass holder in too, not only a token coming back, so "the
  room is shared now" does not rest on the last heartbeat. The ack of the hello waits for the answer.
- A hub is waited out only once it has answered this host since it started.
- No link to the preview before the grant to write is a rule about people from the hub only. Any other
  viewer sees the host's preview but only looks: the host passes on their GET and HEAD requests and
  refuses the rest.

Slice 4: `hubProof` and `SessionOptions.hub` in `client/`, and the pass through the daemon on its
socket only: `daemonHubTransport` in `client/`, the daemon's `/v1/hub/…` forwarding (`daemon/hub.py`,
which also carries the other hub requests of the app) and the same routes in the desktop app's
allowed list. The terminal client does not join this way.

`client/test/hub-room.test.ts` joins a real host through a real relay with this library, the hub
being the fake one.

Slice 5, first pass: the app shows an organization's channels and shared rooms, joins one with a pass
and starts a new shared room after saying what that shows. A session that exists already is shared by
continuing it in the channel, after the same warning: a running one is stopped first, as a host takes
its channel when it starts. Telling a running host to share is not done. Looked at on the local stack: the owner in a browser, a member joining
from the desktop app.
