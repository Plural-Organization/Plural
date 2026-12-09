# ADR 0023: the hub owns organizations, channels and shared-room records

Status: accepted.

ADR 0021 chose the v2 product shape. This decision fixes the ownership and service boundaries that
must be stable before the public hub contract and database schema are designed.

## Context

In v1, a team directory and live session cards belong to the relay. An account belongs to the
separate `accounts` service, while a room and its event log belong to the host on a person's
computer. That split was needed for self-hosting, but it cannot provide an offline organization,
channel or room registry without making the relay a second control-plane backend.

The v2 plan says Organization -> Channel -> Room, but that shorthand is unsafe unless it answers:

- which records are aggregates rather than merely foreign keys;
- what happens to a room when a channel or member changes;
- whether a private room becomes organization data;
- whether the hub is a new service or an extension of the private `accounts` backend.

## Decision

### Backend boundary

The private [`Plural-Organization/accounts`](https://github.com/Plural-Organization/accounts)
repository becomes the Plural control-plane backend. We do not create a separate `plural-server`
service for phase 1.

The final open/closed repository split may rename this repository or fold it into the planned
private `plural-server` repository. That packaging change must not introduce another runtime owner.

It is a modular monolith with two owner domains:

- **identity** owns accounts, browser sessions, machines, certificates and tickets;
- **hub** owns organizations, memberships, channels, shared-room records and their authorization.

They may share one deployment and transactional database, and the hub may use the authenticated
account id directly. Hub rules do not go into the current `accounts.store` module: identity and hub
have separate models, stores and services, with dependencies pointing from hub authorization to an
identity port. This keeps a future service split possible without paying for it now.

The relay is not a control-plane owner. It carries live room traffic and checks short-lived proofs;
it does not store organizations, memberships, channels or the durable room registry.

### Ownership hierarchy

**Organization is the aggregate root.** It owns:

- its name and lifecycle;
- membership and the roles `owner`, `admin` and `member`;
- billing state (`plan`, trial dates, `billing_role`, `seat_status`) and computed entitlements;
- its channels and organization-wide policy, including storage mode.

An account may be a member of many organizations, but an organization is not owned by the account
record. Exactly one active membership has the `owner` role. Transferring that role changes the
membership; it does not re-parent the organization.

**Channel belongs to exactly one organization.** It cannot be moved between organizations. The
organization's membership and entitlements are the outer authorization boundary; channel-level
editors may narrow who can edit channel content but cannot grant access outside the organization.

**A shared-room record belongs to exactly one channel.** Through the channel it belongs to exactly
one organization. It stores durable discovery metadata and lifecycle state, not the running agent:
the room id, owner account, host machine, title, status, timestamps and card data allowed by the
organization's storage mode. The host remains the source of truth for the room runtime and event
log; `full` mode later adds a server copy and does not transfer runtime ownership.

Room ids are stable. A shared room is never moved to another channel or organization; moving work
creates or forks another room with explicit provenance. Removing a member archives their shared-room
records under the organization's retention policy and stops further publication. Their local runtime
may continue as private, but organization history is not silently deleted.

**A private room is not a child of Organization or Channel.** Its runtime, log and metadata remain
local to its owner, and no hub room record or card is published. Inviting somebody to a private room
grants access to that live room; it does not turn the room into organization data. Publishing it as
shared is an explicit operation that creates the hub record and shows exactly what will be sent.

A private room started from an organization records that organization's id in its own session on the
owner's computer, so the app can list it there. The id is a local label: it is never published, grants
nothing and gives the agent no organization context. Another computer or a phone does not see the room.
A room shared with a limit (listed or hidden, ADR 0028) states it in its first publication, so it is
never open in between.

Thus `Organization -> Channel -> Room` means `Organization -> Channel -> shared room record`, not
that every room a person runs belongs to an organization.

### Authority and invariants

- Identity authenticates the account or machine; the hub authorizes every organization operation.
- Clients may explain an entitlement or permission denial but are never its source of truth.
- The relay cannot add a member, change a role, create a channel or publish a room.
- A room owner is an account, not a device key. `host_machine` says where it currently runs.
- Deleting or archiving a parent never converts descendants into records without an owner.
  Destructive retention behavior must be explicit and auditable.
- Plan, trial, seat and role changes are hub events even if billing is implemented later.

### Migration from v1

Each account-backed v1 team becomes an organization with one `general` channel. Account members and
their roles migrate; key-only members do not. A live team session may be registered in `general` as
shared only when its host confirms publication. Private sessions are not imported into the hub.

The old team directory remains readable only for the bounded migration. Once cut over, its writes
stop and the relay no longer owns durable team state.

## Consequences

- The existing accounts repository is reused, along with its account ids and session/machine trust
  boundary, but its current identity store is not allowed to become the hub domain model.
- Organization, channel and shared-room mutations can be transactional without a distributed call
  between identity and hub.
- Public protocol models can express one containment chain and one authorization boundary.
- The host upload path can enforce a simple rule: private rooms send no hub metadata; shared rooms
  send only the contractually allowed record and card fields.
- The next contract decision still has to choose transport, event delivery, versioning, pagination,
  production storage and support for third-party clients. This ADR deliberately does not invent
  those wire details.

## Rejected

- **Keep the hub in the relay.** That preserves two control-plane owners and makes durable state
  depend on a realtime transport.
- **Create a separate hub service now.** It would duplicate identity integration and introduce a
  distributed consistency boundary before scale or team ownership requires one.
- **Put hub behavior directly in `accounts.store`.** Sharing a deployment is not sharing domain
  ownership; one store would couple identity lifecycle to every workspace feature.
- **Attach shared rooms directly to an organization.** A room would have no unambiguous owner for
  channel context, policy or discovery.
- **Register private rooms in the hub.** Even a metadata-only record contradicts the promise that a
  private room does not leave its owner's computer.
