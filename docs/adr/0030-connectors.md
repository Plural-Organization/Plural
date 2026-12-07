# ADR 0030: Connectors through the hub

Status: accepted (2026-12-08)

## Context

Stage 3 of the plan for organization context gives a team's agents the services the team works
in: GitHub, Jira, Linear, Slack, any MCP server. A room runs on its owner's computer, and anyone
in the channel may come into it. A key put on that computer would be readable by its owner and
by whatever runs there. The owner decided (open decisions 1, 2 and 4):

1. Keys live on the hub and calls go through it.
2. A personal connector is used only for its owner's own requests, after they allow it in that
   room; everyone in the room sees what it returns.
3. Owners and admins add the organization's connectors; a channel turns them on.

## Decision

- A `Connector` is an MCP server address with an optional key, kept on the hub and never given
  back. It belongs to the organization (`owner_account_id` none) or to one person.
- A channel's creator or an admin turns the organization's connectors on for the channel.
- The hub speaks MCP to each connector. The room's host asks
  `GET /v1/channels/{c}/rooms/{r}/connector-tools?people=…` for the tools of the channel's
  connectors and of the personal ones of the people in the room, and calls them with
  `POST …/connector-calls`. Only the room's owner, from the room's machine, may ask. The agent
  sees them as `connector__tool`, each call an exec like any MCP tool.
- A call names `on_behalf`, the account that gave the agent the task; none means the host's own.
  A personal connector answers only its owner. The first time its owner's request needs it in a
  room, the hub asks them (`connector_consent` event, told only to them) and the call is refused
  with `needs_consent` until they answer. A no stands for that room.
- Every call is logged: connector, tool, channel, room, who, on whose behalf, whether it worked.
  Owners and admins read the log; what went in and came out is not kept.
- A person who leaves the organization takes their personal connectors with them.

## Consequences

- No key reaches a room's computer, and a room's owner cannot use someone else's account.
- `on_behalf` is said by the room's host, which the hub trusts as it trusts the room's
  transcript. The log names both, so a host lying about it is seen. A stricter hub would check
  it against the message the request came from.
- Services that sign in through the browser (OAuth) need the hub to hold that sign-in; until then
  the hub offers those that take a key or none.
- The real hub must keep keys encrypted and add these routes before this works outside the fake.
- Skills per organization, channel and room (stage 3.4) are not built yet.
