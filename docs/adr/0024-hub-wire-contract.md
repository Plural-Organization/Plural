# ADR 0024: the hub has a versioned HTTP contract and an SSE event stream

Status: accepted.

ADR 0023 assigns organizations, channels and shared-room records to the hub domain inside the
private accounts backend. This decision defines the public boundary used by the open host and
clients. The production implementation remains private; its protocol and fake implementation stay
in the public repository.

## Context

The hub is a control plane, while the relay carries live room traffic. Clients need ordinary
commands and queries plus resumable notifications when organization state changes. Browser requests
already have an accounts session. A host has an accounts certificate and its machine key, but must
prove possession rather than send a bearer credential that can be replayed.

The contract must also keep older desktop clients useful during a server rollout and let public
contributors test clients without the production backend.

## Decision

### Transport and versioning

- Commands and queries use HTTPS with JSON under `/v1`.
- Organization events use Server-Sent Events at `/v1/events`. Event ids are opaque and resumable
  through `Last-Event-ID`. SSE is one-way by design; live room traffic remains WebSocket traffic on
  the relay.
- Collections use opaque cursor pagination with `limit <= 100` and `next_cursor`. Clients never
  derive ordering or identity from a cursor.
- Resource ids are opaque strings with type prefixes (`org_`, `ch_`, existing `r_`, and `inv_`).
  They are stable and never reused.
- Creating an organization, channel or invite accepts an `Idempotency-Key`. Publishing a room is an
  idempotent `PUT` to the client-generated room id.
- The server supports the current contract and N-1. Additive response fields are compatible;
  changing or removing a field requires a new version. Write models reject unknown fields so a
  typo or `visibility: private` cannot be silently accepted.

### Identity and authority

- A browser uses the HttpOnly accounts session cookie with same-origin/CSRF checks from the accounts
  backend.
- A daemon or host sends its accounts certificate and signs the method, path, body hash, timestamp
  and nonce with the certified machine key. The hub verifies the certificate and proof, then derives
  `account_id` and `machine_id`; neither is trusted from a request body.
- The fake hub uses an explicit `X-Plural-Fake-Account` header. Production must never enable that
  adapter.
- Authentication establishes identity. The hub separately checks organization membership, role,
  billing role, seat status and entitlements for every operation.

Any client that can authenticate correctly may use the hosted contract. We do not create a second
private API for official clients, but only supported Plural releases receive compatibility and SLA
guarantees.

### Initial resources

- `Organization` is returned with the caller's `OrgMember` and computed entitlements.
- An invite adds an authenticated account as a member; invite codes are secrets, expiring and
  revocable. The initial contract does not accept a raw `account_id` to add a member.
- `Channel` belongs to one organization and cannot be re-parented.
- `SharedRoom` belongs to one channel. Its owner and host machine are derived or verified from the
  authenticated machine. There is no hub write shape for a private room.

The first executable slice covers create/list organizations, invite/accept membership, create/list
channels and publish/list shared-room records. Organization management (members, roles, ownership
transfer, invite revocation, channel archive) is part of the contract too and is described in
`docs/protocol.md`. Event emission, cards and room-log storage extend this contract in later slices.

### Storage and the public fake

PostgreSQL is the production source of truth. Before Hub tables land, the private accounts backend
gets versioned migrations and moves its identity data off the current ad-hoc SQLite schema. SQLite
or memory may still be used by isolated tests and the public fake; those are not production modes.

The public repository contains:

- strict Python request models and tolerant response models;
- generated JSON Schema and TypeScript types;
- a typed TypeScript client transport;
- an in-memory fake hub that implements the same initial routes and authorization rules.

## Consequences

- The relay does not gain organization APIs or durable control-plane state.
- Browser and machine authentication converge on one account identity without sharing credentials.
- SSE can reconnect through proxies and browsers without inventing request/response correlation on a
  second WebSocket.
- PostgreSQL and migrations are prerequisites for the production Hub implementation in `accounts`;
  the public contract can be built and tested first.
- Strict writes turn accidental private-room publication and misspelled security fields into errors.

## Rejected

- **Put Hub commands on the relay WebSocket.** It couples durable state to the live transport and
  recreates the ownership problem from ADR 0023.
- **Use WebSocket for all Hub traffic.** Commands, caching, retries and authorization become harder
  without improving the control-plane use case.
- **Send the machine certificate as a bearer token.** A copied certificate would be sufficient to
  act as the machine; possession must be proven by a signature.
- **Keep production Hub data in the current SQLite store.** Billing, concurrent membership changes,
  migrations and operational backups need a production database and explicit schema lifecycle.
- **Only ship mocks inside UI tests.** They drift independently and do not prove the public contract.
