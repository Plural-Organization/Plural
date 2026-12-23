# ADR 0027: an organization and each channel keep a context agents read and search

Status: proposed.

## Context

An agent in a room knows the repository it runs in and what the people in the room tell it. It does
not know what the company makes, the words the team uses, or what the backend channel agreed last
week, so every room starts by asking or guessing. The internal context plan asks for a
context that is written by people, grows from rooms and chat, is searched by agents rather than read
whole, and is open to everyone who reads it: what is in it, who added it, from where, and when.

## Decision

### Pages in two scopes

The hub keeps `ContextEntry` records: the organization's own (`channel_id` null) and one set per
channel. Every entry is a page in one format: an optional emoji icon, a title and a markdown body of
up to 50 000 characters. Pages nest under `parent_id` within their scope and are ordered among their
siblings by `position`, so each scope reads as a tree, like a notebook. Headings, lists, to-dos,
quotes, code and dividers are markdown; pictures and files are links to the channel's attachments
(`plural-attachment:<id>`). A page's files stay as long as it does, also when the message they were
sent with is deleted, and open to whoever reads the page; naming the id of a file somebody else has
uploaded and not sent opens it to nobody. Markdown is what agents, search and versions read, and what the app's
block editor writes. A page records who created it and who changed it last, and where it came from
(`source`: a chat message or a room, and whether a person or an agent wrote it there).

Nothing is deleted. The app saves a page as it is typed; edits by one person within ten minutes of
their last version join it, so the history keeps versions people can tell apart rather than one per
word. Pinning, moving and archiving always make a version of their own.
`GET /v1/context/{entry}/history` returns them all. A page is put away with `status: archived`,
together with the pages under it, and brought back with `status: active`.

### Pinned and searched

A pinned entry goes to every agent of its scope in whole. The pinned entries of one scope hold at
most 8 000 characters together, so the start of a room stays small; the hub refuses a pin past that
(`422 pinned_full`). Everything else is found by search:
`GET /v1/orgs/{org}/context/search?q=…[&channel=…]` ranks the active entries of the organization and
its channels, or of the organization and one channel, and returns each with the lines that matched.
The hub uses its database's full-text search; meaning-based search comes later, if words are not
enough.

### Who writes

Owners and admins write the organization's context. Any member writes a channel's. Anyone may
suggest an entry for either (`proposed: true`); it waits as `proposed` until somebody who could have
written it takes it in. Only an entry's author or an admin archives it. An archived channel's context
is read-only.

An owner or admin may let one member's agents write the channels' context at once
(`agent_writes_context` on the member, set with `PATCH /v1/orgs/{organization}/members/{account}`,
by whoever may change that member's sharing). The host still sends an agent's page as a suggestion
with `source.by: agent`; the hub makes it active when its author has the flag and the page is a
channel's. The organization's own context always waits for a person. The page keeps its source, so
everyone sees an agent wrote it, and its history, so it can be undone.

### Seen as it changes

Each change is a `context` event in the organization's event stream, so an open context page and a
running room see it at once.

### Through the daemon

The app reaches the hub through the daemon's list of routes (ADR 0024), which takes the new routes
and three new query fields: `status` from a fixed list, `channel` as an id, and `q`, the one field of
free text, limited in length and to printable characters.

## Consequences

- A room shown in a channel puts the pinned pages of its organization, then its channel, into its
  agent's system prompt (`GET /v1/channels/{channel}/context/brief`, asked again every half minute),
  and gives the agent `context_search` and `context_read` over the rest, as its owner. A room's
  timeline names the pages an answer relied on. A private room has no team context.
- The agent suggests a page with `context_propose`: it waits as proposed, with the room as its
  source, and search does not find it until a person takes it in. Any chat message becomes a
  page of its channel with one click, its pictures and files included.
- A page is deleted for good only once put away (or while still a suggestion), with the pages
  under it and all its versions, by its author or an admin; the organization's pages by owners
  and admins. Deleting sends a `removed` event.
- A suggestion from an agent reaches the context without a person only in a channel, and only for
  members an owner or admin chose; otherwise the context stays what the team agreed.
- Pictures and files in the organization's own pages need an upload of their own; until then they
  live in channel pages.
