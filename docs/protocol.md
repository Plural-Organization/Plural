# Protocol v1

JSON over WebSocket. Every frame is an `Envelope` (`src/plural/protocol/envelope.py`):
`v, id, kind (cmd|evt|ack), type, room, ts, actor, seq, to, token, re, ok, error, payload`.

- Commands: `src/plural/protocol/commands.py` (discriminated by `type`).
- Events: `src/plural/protocol/events.py`; durable events carry `seq`, transient ones do not.
- Unknown fields are ignored, unknown `type` is rejected with `invalid`.
- JSON Schema for clients: `uv run python scripts/gen_schema.py` → `client/src/protocol/*.schema.json`;
  `npm run gen --workspace client` generates the TypeScript types beside them.

## Hub control plane v1

The Hub contract is HTTPS JSON under `/v1`; organization events will use resumable SSE at
`/v1/events` (ADR 0024). Implemented so far:

- `GET|POST /v1/orgs` — list or create organizations; a new one starts with a `#general` channel, which counts toward the plan's channel limit;
- `PATCH /v1/orgs/{organization}` — rename or set the logo (owner). Only the fields sent change and
  `logo: null` removes it. A logo is a `data:` URL of a PNG, JPEG or WebP, base64, at most 48,000
  characters, returned in the organization record;
- `GET /v1/orgs/{organization}/billing` — which limits apply, why and until when, the shared sessions
  they count (`rooms`), and the subscription (owner or admin). `subscription.yours` says whether the
  person asking is the one who pays: a new owner is not, until they subscribe themselves. A hub that
  does not say yet leaves both `null`;
- `POST …/billing/checkout` (owner) and `POST …/billing/portal` (whoever pays, also once they are no
  longer the owner or a member) answer with a page of the payment provider to open (ADR 0042).
  `409 subscribed` when there is a subscription already, `409 not_subscribed` when there is none of
  theirs to manage, `503 billing_off` on a hub that takes no payments.
  An organization whose subscription would renew cannot be deleted: `409 subscription_active`;
- `GET /v1/orgs/{organization}/members` and `PATCH|DELETE /v1/orgs/{organization}/members/{account}` —
  list, change a role or billing role, remove or leave; `agent_writes_context` lets that member's
  agents write the channels' context without review (owner, or an admin as for sharing, ADR 0027);
- `GET|POST /v1/orgs/{organization}/channels` — list or create channels;
- `PATCH|DELETE /v1/orgs/{organization}/channels/{channel}` — rename or describe a channel, say its
  `goal` and the `repos` its tasks are about, or archive it (owner or admin);
- `GET|POST /v1/orgs/{organization}/invites` and `DELETE /v1/orgs/{organization}/invites/{invite}` —
  list (without codes), create and revoke invites (owner or admin);
- `GET /v1/invites/{code}` — where an invite leads, also for whoever is not signed in;
- `POST /v1/invites/{code}/accept` — join;
- `GET /v1/channels/{channel}/rooms` — list shared-room records;
- `PUT /v1/channels/{channel}/rooms/{room}` — share a room (idempotent);
- `PATCH|DELETE /v1/channels/{channel}/rooms/{room}` — change a shared room, or take it off the hub;
- `GET|POST /v1/channels/{channel}/tasks`, `GET|PATCH /v1/tasks/{task}`,
  `PATCH /v1/tasks/{task}/links`, `GET|PUT /v1/tasks/{task}/story` and `POST /v1/tasks/{task}/actions` — a channel's tasks (below);
- `GET /v1/tasks/inbox` — what the caller's inbox shows of tasks, in every organization.

Organization rules:

- There is exactly one `owner`. Making another member `owner` transfers ownership and leaves the
  former owner an admin; the owner cannot leave or be demoted otherwise (`owner_required`).
- Only the owner changes roles and creates admin invites. An admin invites and removes plain members
  and sets billing roles of plain members and of themselves. Anyone else may only leave.
- An invite has a use limit (`max_uses`, default 1) and a lifetime (`expires_in_days`, default 7).
  A member accepting one again changes nothing. The member records the `invite_id` they came by.
- Removing a member archives their shared rooms and revokes the invites they created. A demotion
  revokes the invites the new role could not create. When somebody else removes a member, or takes
  from them a role their invite gives, the invite they came by is deleted too, for everyone who has
  it. Leaving by oneself does not touch it. There is no ban list: someone who still holds another
  valid invite can join again.
- Only the first organization an account creates has the 14-day trial; it starts when a second member
  joins or the first shared room is published. Entitlements are computed on every read.
- A contributor seat is `inactive` until its holder publishes a shared room.
- Over a limit (for example after the trial), everything stays readable and rooms can be archived, but
  publishing is refused with `over_limit`. Archived channels and rooms are read-only; archiving a
  channel archives its rooms. A contributor who became a guest can still archive their own rooms.

Tasks (ADR 0057). Every member of the organization reads and adds them; anybody else gets `404`. On
the public fake only so far:

- A task goes `proposed` → `open` → `taken` → `review` → `done`, or `dropped`. Each step is an
  action (`verb`) with an `Idempotency-Key`: `open`, `offer`, `decline`, `take`, `give_back`, `review`,
  `ask_review`, `reviewed`, `hand_over`, `keep`, `take_over`, `untake`,
  `resume`, `done`, `drop`, `reopen`, `move`, `archive`, `restore`. One that does not fit the state is
  `409 bad_state`.
- `take` names the `text_version` the person read. `409 text_changed` when the title, text or
  repository changed since, `409 already_taken` for the second of two, `409 waits` while a task named in
  `after` is not done. Nothing takes a task but this request.
- `PATCH` edits a task that is not closed, by any member, and names the `text_version` it started from.
  Only the taker changes the links. `room_id` is taken only for the taker's own open room in the
  channel, and is shown only while the room stays open to the channel.
- A task nobody has taken is on the shelf `now` or `later`; a new one goes to `later` unless it is
  offered to somebody or says `now`. What was left in `later` for 30 days is archived, unless another
  task waits for it. `GET …/tasks?list=now|later|done|archived` reads one list, newest first, with
  `mine=1`, `repo=`, `limit` and `cursor`; `q=` searches all of them, dropped and archived ones too.
  `counts` are of the whole channel.
- When a member leaves, what they had taken is open again.
- `hand_over` (`to_account`, null for whoever takes it first; optional `note` and `files`, how many the work
  changes) offers a `taken` task or one in `review` with its work (ADR 0063). Only the taker does it, not to
  themselves (`422 own_work`). `handoff` then holds it with `waits: true` and the task stays theirs. `take` by
  whom it is for passes the task with its state, branch and pull request; `room_id` is cleared, and `waits`
  becomes false. `decline`, by the one named, and `keep`, by the taker, end it. `take_over` (`text_version`) is an owner's
  or an admin's, and clears `handoff`. `untake` undoes one's own `take` or `take_over` when no session came of it:
  who had it has it again. `last_from` is who the last act took the task from, and null after any other.
- `ask_review` (`to_account`, null to withdraw) names a colleague as the task's `reviewer`; only the taker
  does it, while the task is in `review`, and not of themselves (`422 own_work`). `reviewed` is that
  colleague's word that they looked; it clears `reviewer`, as leaving `review` does, and approves nothing.
- `last_verb`, `last_by` and `last_at` say what was last done with a task. An edit, a link and `ask_review`
  change none of them.
- `GET /v1/tasks/inbox` answers `offered` and `reviews`, at most 100 each, and `news`, at most 20, the latest
  first, archived channels left out. `offered`, with what is handed to the caller by name, waits for the caller's answer and `reviews` for their look.
  `news` are tasks the caller wrote or took that somebody else took, took over, declined, gave back, sent for review,
  looked at, closed or dropped in the last 7 days, and the caller's own that closed with a pull request; one
  that is in the other two is not told here too. The inbox shows these tasks themselves, not inbox items: one
  that somebody else took leaves `offered` by itself. A hub without the route (404 or 405) has none of it.
- `PUT /v1/tasks/{task}/story` keeps the work told in chapters (ADR 0060): only the taker puts it, while the
  task is `taken` or in `review`, and it replaces the one before. Every member reads it; `404 no_story` when
  there is none. `pieces` name parts of the change by a digest of their lines, never the lines themselves. It
  changes nothing of the task, and is told with an event of the task. A hub without the route has no stories.
- Reading a colleague's work is the daemon's `POST /v1/tasks/{task}/change` (`folder`): it fetches the task's
  branch and its base into that clone, checks nothing out, and answers with `path`, `base` and `head`.
  `POST /v1/tasks/{task}/remarks` (`head`, `remarks` of `path`, `line`, `old`, `text`) puts remarks on the
  pull request as one review that only comments. Both are for the desktop app alone.
- `via` names the assistant outside Plural a task was added from, as that app calls itself. The hub sets
  it; a task made through these routes has none.
- `files` are attachments of the task's channel (ADR 0026: at most 5 MB each), at most 10 a task, each with
  who added it, when, and `made_by` `person` or `agent`. They are uploaded to the channel first and named in
  `POST …/tasks` or `POST /v1/tasks/{task}/files` (`id`, `made_by`) by who uploaded them. Any member adds
  one to a task that is not closed; `DELETE /v1/tasks/{task}/files/{attachment}` is for who added it, the
  task's author, an owner or an admin. Neither changes `text_version`. `422 bad_attachment` (not in this
  channel, or somebody else's), `409 attachment_sent` (already in a message, a page or a task),
  `409 too_many_files`.
- Taking one to work on it here is the daemon's `POST /v1/tasks/{task}/take` (`folder`, `text_version`,
  optional `agent`, `relay_on_request`, `over` to take it over; the apps on this computer only). It fetches the base branch from
  the remote of the folder that is the task's repository, takes the task on the hub, makes a worktree and
  starts a private room in it (ADR 0058). Before the hub gave the task nothing is changed; when the room
  does not start, the task is given back, or goes to who had it. The answer is the room with `task`, `branch`, `base` and
  `continued`. The client then sends `task.start`.
- Sending its work for review is the daemon's `POST /v1/sessions/{room}/review` (`title`, `text`, `files`;
  the apps on this computer only). `GET` first shows what would go: `commits`, `uncommitted` and `files`,
  which names that list; `commits` leaves out those the pull request has already, and `sent` of
  `GET /v1/sessions/{room}/worktree` says that all of it is there. When the list is another one by then the answer is `409 files_changed`. It commits,
  merges the base as the remote has it now, pushes the branch, opens a pull request with `gh` where it is
  signed in, links both to the task and moves it to `review`. `409 conflicts`: nothing was pushed. The
  answer has `task`, `pull_request` and `page`, where one is opened by hand. It may be sent again.
- Handing it over is the daemon's `POST /v1/sessions/{room}/task-handover` (`note`, `to_account`, `files` as
  above; the apps on this computer only). It commits and pushes as sending for review does, but does not merge the
  base, links the branch and sends `hand_over`. The answer has `task`.
- `GET /v1/sessions/{room}/pull-request` says how that pull request stands, read with the person's `gh`:
  `state`, `head`, `checks` (`none`, `running`, `failed` once none runs, `passed`), `failed`, `remarks`
  (threads and requests for changes that nobody resolved, without those the person answered last), the
  `task`, and `as_pushed`, whether the session's folder holds just what was pushed. `GET
  /v1/sessions/{room}/pull-request/failures` gives the end of the logs of the checks that failed. Both are
  for the apps on this computer only. `409 no_pull_request`, `409 not_yours`, `503 github_unread`. The app
  asks once a minute while it is open; it gives a failure to the agent as a prompt, sends the repair
  through `review`, and closes the task (`done`) once its pull request is merged.
- A channel's files (ADR 0062) are its attachments that a message, a page or a task has, and those added at
  `POST /v1/channels/{channel}/files` (`attachment`, `made_by`, `room_id`): an upload of the sender's to that
  channel, used nowhere yet (`422 bad_attachment`, `409 attachment_sent`). Voice messages and direct messages
  have none. `GET …/files` lists them, the latest changed first, with `q=`, `made_by=person|agent`, `limit`
  and `cursor`. A hub without the route (404 or 405) has no files.
- A file's `id` is the id of its first attachment and stays; `GET /v1/files/{file}` takes the id of any
  version and answers with all versions and notes. `GET /v1/attachments/{attachment}?latest=1` gives the
  bytes of the last version, which is what a link to a file means.
- `POST /v1/files/{file}/versions` adds a version made from `base_version`. If that is not the last one the
  answer is `409 file_changed`. `resolves` names the notes it answers. The same attachment sent again gets the
  same answer. A file with a second version stays when the message, page or task it came with goes.
- `POST /v1/files/{file}/notes` (`version`, `body`, and `quote` or `point`, a place in a picture as parts of
  its width and height) writes a note; `PATCH …/notes/{note}` (`resolved`) is for any member, `DELETE` for its
  author, an owner or an admin.
- `DELETE /v1/files/{file}` is for who added it, an owner or an admin; `409 file_in_use` while a message, a
  page or a task has any version of it.
- The stream tells of a file added, a version and a note as `file`, and of a deleted one as `removed` with
  `what: "file"`. A file that came with a message, a page or a task is told of by their own events.
- An owner or admin may have events on GitHub suggest tasks (ADR 0061). `PUT /v1/channels/{channel}/watches`
  (`repo`, one of the channel's on GitHub; `checks`, `issues`, `label`, `language`) sets what one repository
  suggests, and replaces what was asked before. Its answer has the `watch` and the `hook`: the `url`, `secret`
  and `events` GitHub's webhook takes. The secret is in no other answer and stays the same when asked again.
  `GET` on the same path lists the watches for every member, with `heard_at`, when GitHub last sent
  something; `DELETE /v1/watches/{watch}` ends one, as taking the repository off the channel does.
- What an event suggests is a `proposed` task on `now` with a `trigger`: `kind` (`check` or `issue`), `url`,
  `label`, `by`, `outside`. Its `created_by` is who set the watch, but it is not listed as theirs and is
  never news to them. Any member may `drop` it while it is `proposed`. It is `dropped` by the hub, with no
  `last_verb`, when the check passes or the issue is closed, and archived when nobody answered for 30 days.
- The apps on a computer set a watch with the daemon's `PUT /v1/channels/{channel}/watches`, which also adds
  the webhook with the person's `gh`. The answer is the `watch` and `hook`: null when GitHub took it, else
  what to add by hand, with the `page` for it. `DELETE /v1/channels/{channel}/watches/{watch}` removes both;
  `disconnected` is false when the webhook stayed on GitHub. Both are for the apps on this computer only.
- Changes are told as `task` events, also of a task whose `waits_for` changed because another closed.

Shared rooms:

- `PUT` is the explicit step that shares a room. A host reports status and card changes with `PATCH`,
  which never creates one, so a heartbeat cannot bring back a room that was made private.
- The room's owner changes it; a status or card change comes from the authenticated machine that hosts
  it. An owner or admin of the organization may archive or delete another member's room, nothing else.
- `owner_account_id`, sent alone by the current owner, hands the room to a member with a contributor
  seat. The new owner then names their own computer in `host_machine`.
- `host_key` is the public key of the hosting computer ("Sealed connections" below), from a host that offers the sealed channel of
  ADR 0037. The hub takes only the key that `host_machine` is made from, sent by that computer
  (`403 wrong_machine`). A `PUT` without it leaves the room without one; a `PATCH` keeps it, unless
  `host_machine` changes. Handing the room over keeps the old key until the new owner's computer
  reports.
- `DELETE` removes the record: the owner making the room private again, or a manager deleting it.
  Sharing it again takes another `PUT`.
- A seat becomes active when its holder shares a room or reports one `running`. A lone `offline` from
  the hosting machine is accepted without a seat and over the limits.

Joining a shared room (ADR 0025):

- A room's `url` is where clients open it, or `null` when it cannot be joined from outside the host's
  computer. The host sends it in `PUT` or `PATCH`. The hub takes only `<relay>/<room id>` for a relay
  it is configured with (`422 unknown_relay`).
- `POST /v1/channels/{channel}/rooms/{room}/pass` with `{key}`, the device's public key, answers a
  member with `{room_pass, url, expires_at}`. It refuses someone who is not a member (`404`), an
  archived channel or room, and a room without a `url` (`409 room_unreachable`). Being over a limit
  does not refuse it.
- A pass is `base64url(claims).base64url(signature)`, signed with the key of
  `/.well-known/entitlement-key`, for 60 seconds. Claims: `v`, `aud: "room"`, `room`, `channel`,
  `account`, `name`, `holder` (the key sent), `iat`, `exp`. It is neither a certificate nor a ticket.
- `POST /v1/channels/{channel}/rooms/{room}/access` with `{accounts}` (1–100) answers
  `{accounts}`: those of them who may still be in the room. Only the room's owner from the machine
  hosting it may ask (`403 wrong_machine`).
- A client asks for a pass only when it has no token for the room, for the public key of its own
  device key, and signs the join with that key. A browser asks the hub with its session; the desktop
  app asks through the daemon (below). In `client/`, `hubProof` builds `session.hello.hub` and
  `SessionOptions.hub` sends it.
- Time is the hub's. A join is signed for the moment the hub gave the pass (`ts` is its `iat`), and
  the host checks both by the hub's clock. A computer signs its requests by that clock too: the hub
  refuses one more than a minute off (`401 signed_out`), and a computer's own clock may be. It
  learns the difference from the `Date` of every answer and makes a request refused for it again.

How the desktop app reaches the hub:

- Its page has no account session, so it asks the daemon: `/v1/hub/<path>` stands for the hub's
  `/v1/<path>`, signed as the computer's account. The socket only; a page gets `403 local_only`.
- Only what a person does in the app is forwarded (`daemon/hub.py`): organizations, members,
  channels, invites, a channel's rooms (read, change, remove) and the room pass. Sharing a room and
  asking who may stay in it are the host's own requests; anything not listed is `400 bad_request`.
- The body, `Idempotency-Key` and the page `?cursor=` go along. A hub refusal keeps its status and
  code, an answer with no body is `204`, and a hub that cannot be reached is `502 hub_unreachable`.
- In `client/`, `createHub(daemonHubTransport(transport))` makes the same calls a browser makes with
  `fetchHubTransport`.

How a host shares a room:

- Only `plural host --channel <id>` (the daemon's `POST /v1/rooms`, or `POST
  /v1/sessions/{room}/resume` for a saved session, with `visibility: "shared"` and `channel`) shares
  one. The environment cannot, and a private room makes no hub request at all.
- A host takes its channel when it starts, so a session that is running is stopped before it is
  shared (`409 room_running` otherwise). A saved session continued into a channel sends its title.
  A room id belongs to one channel: the hub refuses it in another (`room_conflict`).
- The hub is the accounts service the computer is signed in to; requests are signed as in ADR 0024.
- The host `PUT`s once, remembers the channel in the session and then reports status, repository name
  and title with `PATCH`: on change, every 30 seconds, and `offline` on the way out. A resumed session
  only `PATCH`es. A refusal that waiting cannot fix (removed, archived, handed over, another machine)
  makes the host forget the channel; the room is private from then on.
- A fork of a shared room is private. A room taken over by another host is not reported by it yet.
- `url` is sent only when the host has a relay address reachable from outside (no IP that is not
  global, no single-label or `.local`-like name), so a direct host and a development relay publish
  none. On `unknown_relay` the room is listed without one and the host says so.

The inbox between colleagues (ADR 0026, proposed: the models exist, no hub serves them yet):

- An `InboxItem` goes from one member of an organization to another. `kind` is `message`, `ask`,
  `task`, `review` or `handoff` (hand work in progress over to the sender); `text` is 1-8,000 characters; at most 8 `attachments`, each a `room` or `branch`
  reference, a `card` or a `quote` of at most 4,000 characters. A private room is never named, only
  quoted by hand.
- `POST /v1/inbox/items` (`InboxItemCreate`, `Idempotency-Key` required) creates one. The sender is the
  authenticated account; a body that names one is rejected. A person who is not a member of the
  organization, or the sender themselves, is `404`.
- `GET /v1/inbox` lists the caller's items (`?state=`, cursor paging). Changes arrive on the event
  stream as `inbox.item`.
- `GET /v1/inbox/sent` lists what the caller sent, to follow it (cursor paging). The hub's own replies
  are left out, and a `snoozed` item reads as `seen` with no `snoozed_until`: a snooze is the
  addressee's. A hub without the route answers `404` or `405`, and the client shows no such list.
- `POST /v1/inbox/items/{item}/actions` (`InboxAction`, `Idempotency-Key` required) changes the state.
  `verb` is `seen`, `snooze` (needs `snooze_until`), `accept`, `answer` (needs `text`), `decline`,
  `pass_on` (needs `pass_to_account`), `done`, or `withdraw` (the sender, while `new` or `seen`). A
  field the verb does not use is rejected.
- Limits: 60 items a day from one sender to one person, 20 open from one sender to one person, 300
  open for an addressee (`429`). Resolved items are deleted after 30 days, open ones after 90.
- A task from an item runs as a guest prompt under the addressee's policy; nothing is run before the
  addressee acts.

Creation accepts `Idempotency-Key`. Collection replies have `items` and `next_cursor`; pass `limit`
(1–100, default 100) and `cursor` to page. There is no
Hub write model for a private room: write models reject unknown fields, so `visibility: "private"`
is an error rather than an accidental publication.

Python models are in `protocol/hub.py`; `hub.schema.json` and generated `hub.ts` are the public wire
types. `client/src/hub` is the transport-independent TypeScript client. `fake_hub` is the public
in-memory contract implementation; it authenticates only through the conspicuous
`X-Plural-Fake-Account` test header and must never be used as production auth.

Relay framing (`src/plural/protocol/relay.py`): host opens `/host/{room}` with `relay.open` (public key + signature over room id, and optionally `entitlement`, a certificate from an accounts service; a relay run with `--accounts-url` checks it against the service's public key, logs the result and still opens the room unless it is also run with `--require-account`, which closes the socket with 4402, 4403 or 4503 and a human reason instead, and any other relay ignores it; see ADR 0013 and 0017); guests connect to `/{room}`; relay wraps guest frames into `relay.frame{conn,data}` and reports `relay.closed`. HTTP to `/p/{room}/…` (any method, body up to 1 MB) goes to the room's host as `relay.http{id,method,path,headers,body}` and comes back as `relay.http.reply` parts (status and headers in the first, base64 `body`, `end` on the last); a request for a top-level page (`Sec-Fetch-Dest: document`) is refused, and a request elsewhere whose `Referer` is under `/p/{room}/{secret}/` is redirected there with 307.

Prompt mode: `session.set_prompt_mode` (host only) appends `session.prompt_mode_changed`; `SessionState.prompt_mode` is `open` (participant prompts go straight to the agent) or `review` (they become proposals). See ADR 0004.

Chat mode: `session.set_chat_mode` (host only) appends `session.chat_mode_changed`; `SessionState.chat_mode` is `mention` (a plain message is `chat.send` to the room and the agent reads it; a message that tags `@plrl` is a `prompt.submit`) or `all` (every message is a prompt, `/team` is chat the agent does not see). The clients choose between `chat.send` and `prompt.submit` from the mode. A new session starts in `mention`; a state without the field, from a session older than the mode, is `all`, and `plural host --chat` overrides the stored mode at start.

Permission mode: `session.set_permission_mode` (host only) appends `session.permission_mode_changed`; `SessionState.permission_mode` is `default` (edits and commands ask), `accept_edits` (writes are allowed), `sandbox` (writes are allowed, and so is `bash` while it runs in the host's sandbox; a call with `outside_sandbox` asks; a host takes this mode only when its `session.welcome` says `sandbox: true`), `plan` (writes and commands that are not allowed by a rule are denied, and each prompt carries a plan-mode note to the agent) `auto` (the host's own writes, commands, `web_fetch` and `web_search` are allowed) or `danger` (like `auto`, and the guest-turn taint is lifted too, so writes, commands and web reads a guest started are allowed). Deny rules apply in every mode; the guest-turn taint applies in every mode but `danger`. Folders outside the workspace and protected paths are asked or refused by their own gate, in every mode. A host that continues its own session after a restart keeps the mode it had, except `danger`, which goes back to `default` on every start; a host handed the room by another one (ADR 0019) starts in `default`. Trusted participants: `trusted.set` (host only: `participant_id`, `enabled`; only a connected `participant`) appends `trusted.changed`, and `SessionState.trusted` lists them. A run whose provenance names one of them, that is not an inbox item and not `mixed` (a second guest's prompt joined it), is evaluated as in `danger` mode; `plan` still holds. Leaving, a role change, a revoke, a handover and every host start drop the trust.

Context: `SessionState.context` holds the agent's context fill (`tokens`, `window`, `compact_at`; `window_known` is false while nobody has said how much the model takes and `window` is assumed), what it is spent on (`parts`: a `kind` such as `system`, `skills`, `tools`, `messages` or `tool_results` with the tool's `name`, and its `tokens`, estimated from length and scaled to the provider's count) and `hit`, the share of the latest request read from the provider's cache (null before one was measured), and follows `context.usage`, which the host appends after every model response, after a compaction and when the model changes. `context.compact` (host only) starts a compaction at once when the agent is idle, as a run with an empty `prompt_id`; during a run it is deferred to the next step. A transient `context.compacting` (`run_id`, `tokens_before`) marks the start of every compaction, automatic or requested, and `context.compacted` its end: the `summary`, `tokens_before` and `kept_from`, the first message kept as it is after the summary (`prompt:<prompt id>` or `call:<tool call id>`, or null when nothing was kept).
Background commands (ADR 0055): `SessionState.background` lists the commands the agent left running (`id`, `command`, `about`, `started_at`) and follows `background.changed`. The host-only `background.stop` (`id`) stops one. When one ends, the host prompts the agent with `via` of `job`; `display` says which.

Files put back (ADR 0050): the host-only `files.restore` (`before_prompt_id`) puts the files the agent changed since a prompt back to how they were before it, while the agent is not running. `files.restored` names what was `restored` and what was `left` as it is: someone else changed it since the prompt, or what it held was not kept.

Steps (ADR 0049): `SessionState.steps` is the agent's list of what it is going to do (`text`, `state` of `todo`, `doing` or `done`) and follows `steps.changed`, which holds the whole list. The agent changes it with its `steps` tool; a list that is done is emptied when the next run starts. When a run has answered with steps left, the host asks the agent once for the list as it now stands, so a `steps.changed` can follow the answer before `run.ended`.


MCP: `SessionState.mcp` lists the host's MCP servers (`name`, `transport` of `stdio` or `http`, `scope`, `status` of `connecting`, `ready`, `failed` or `off`, `tools`, `error`) and follows `mcp.changed`. The host-only commands `mcp.add` (`name`, a `command` with `args` or a `url`, `scope`), `mcp.toggle` (`name`, `enabled`, `digest`), `mcp.restart`, `mcp.remove` and `mcp.import` change them; connecting happens in the background and shows up as later `mcp.changed` events. `launch` is what a server of the workspace runs or reaches, at most 500 characters and with the secrets in it masked; it is empty for the host's own servers. `digest` names the exact configuration behind it until the host's next start; a client that sends it back with `mcp.toggle` is refused when the file says something else by now, and the new `launch` follows in `mcp.changed`. Without a digest nothing is compared. Server environment and headers never appear in events. MCP tools reach the agent as `mcp__<server>__<tool>` with risk `exec` and subject `<server>/<tool>`.

Models and sub-agents: `agent.changed` carries the main model's label in `agent` and the fast model's in `fast` (empty when there is none); `SessionState.fast_agent` follows it. `SessionState.agents` lists the sub-agents (`name`, `description`, `role` of `fast` or `main`, `tools`, `scope`, `read_only`) and follows `agents.changed`. The host-only `agents.create` (`name`, `description`, `prompt`, `tools`, `model`, `scope`) writes an agent file into `.agents/agents` and `agents.remove` deletes one Plural wrote. A sub-agent is the `agent` tool with risk `read` when all its tools read, `exec` otherwise; its own tool calls go through the host's gate and stream into the `agent` call's output.

Usage: at the end of every run the host appends `usage.recorded` with `lines` of `role`, `model`, `agent` (empty for the conversation, `compact` for summaries, or a sub-agent's name), `uses` and `usage`. `SessionState.usage` adds them up per role, model and agent.

Skills: `SessionState.skills` lists the installed skills (`name`, `description`, `scope` of `project` or `global`) and changes with `skills.changed`, which also names what was `added` and `removed`. `skills.search` (participants and the host) answers the sender alone with a transient `skills.found` holding `hits` of `package` (`owner/repo@skill`), `name` and `installs` from skills.sh. `skills.install` (host only, `scope` defaults to `project`) downloads the skill from GitHub in the background; a failure comes back to the sender as an `error` event. `skills.remove` (host only) deletes a skill from a folder Plural installs into. `skills.switch` (host only: `name`, `on`) turns a skill installed on the host's computer (global scope, not a project's or the organization's) on or off for every session there; `skills_on.json` in its data folder keeps each name with the folder that was turned on, so another skill of that name, in a project opened later, is not on, and removing the skill forgets it. An on skill has `always` in its view, and its instructions (the SKILL.md without frontmatter, up to 20,000 characters each, by name) go into the system prompt after the skills list, so the agent follows them from the first message, the way a Claude Code plugin's session hook does. Only the host turns a skill on; nothing in a skill can.

Agent: `SessionState.agent` names the agent that answers (for example `anthropic · claude-opus-5-5`) and follows the durable `agent.changed` event. It changes only while no run is active.

Host control channel (not part of the wire protocol): a client that started its own host with `plural host --json` keeps the host's stdin open and writes one JSON object per line, `{"id", "type": "configure" | "test" | "catalog" | "install" | "relay_on" | "relay_off", "config": {"provider", "model", "base_url", "api_key", "context_window"}}`. The host answers on stdout with `{"type": "result", "id", "ok", ...}`: `configure` swaps the provider and returns the new `agent` label, `test` makes a short real request and returns `message` or `error`. `catalog` returns the provider presets (each with the optional SDK it needs, `extra`) and `extras`, the optional model SDKs (`anthropic`, `openai`) with whether each is installed. `install` takes `"extra": "anthropic" | "openai"` and installs that SDK into the host's own environment from the pins its package declares, so a client can offer it without restarting the host. `relay_on` (with an optional `relay` address) and `relay_off` open the running room to other computers and close it, and return the `host_link` and `guest_link` it has now; the `local_link` of the `ready` line stays the same (ADR 0038). Unasked, the host also writes `{"type": "links", "host_link", "guest_link", "local_link"}` whenever its links change: when the relay is switched, and every half `token_ttl_s` when it renews the token its own links carry. Closing stdin stops the host. API keys travel only through this local pipe, never in protocol frames, argv or the log, and a key received here is added to the redactor at once.

Opening a part of the app (ADR 0064): the agent's `open_in_plural` makes the host send the transient `app.asked` (`place`, an `AppPlace`; `target`: a path in the workspace, or the id of a task, a file or a channel; `organization` of that channel) to the host's own clients and to nobody else. A client that has no such place ignores it or says so. Nothing is answered.

The app's browser (ADR 0065): a host's client that has one sends `browser.offer` (`offered`) after each welcome; the last one to offer it serves the agent. For a call of `browser_open`, `browser_look` or `browser_act` the host sends the transient `browser.asked` (`ask_id`, `act`, and what the act needs: `tab`, `url`, `ref`, `x`, `y`, `text`, `site`, `sites`) to that connection alone, and takes `browser.answer` (`ask_id`, `ok`, `text`, `tab`, `site`, `picture_b64`) from it alone, for a minute. Both commands are the host's only.

Live output: while `bash` runs, the host broadcasts the transient `tool.output` with whole lines (batched at most every 100 ms, at most 64 KB per call) after redaction; `tool.ended` still carries the complete output. Clients show the tail and must not rely on receiving every chunk.

Queue: a prompt accepted while a run is active is appended to `SessionState.queue` (`prompt.accepted` with an active run) and leaves it with `prompt.dequeued` and a reason: `delivered` when the agent takes it, `cancelled` when the author or the host removes it with `queue.cancel`, `dropped` when the run is aborted or the host restarts. Its `transcript` entry moves to the end of the transcript when it is `delivered`, after what the agent did meanwhile, and is removed when it is `cancelled` or `dropped`: the conversation holds only what reached the agent, where it reached it. `now` (the default) steers the active run, the prompt reaching the agent after its current tool call; `follow_up` waits until the agent has finished its answer. The app sends `steer`, which does the same as `now`.

Sealed connections (ADR 0037): a client that knows the host's key sends `seal.hello` (`v` 1, `ephemeral`, a fresh X25519 public key) before anything else. The host answers `seal.welcome` (`ephemeral`, `host_key`, `signature`, `successions`). `signature` is the host key's over `plural-room:1:host`, then `plural-room:1`, the room, `host_key`, the client's `ephemeral` and the host's, joined by newlines. Everything after that, in both directions, is `seal.data`, whose `data` is one envelope sealed with AES-256-GCM; messages are counted, so they open only once and in order. The client goes on only when `host_key` is the one it expects, or the one `successions` lead to from it: the statements in which earlier hosts named the next (ADR 0019). It then knows the room by that key. The expected key is `key` in the room's links and `host_key` on its card in the hub. The first message decides: a connection that starts sealed is closed at its first plain or broken message, and one that starts plain stays plain. Hosts take both kinds for now. Plural's own clients use the channel whenever they know the key, and never fall back: without the proof they send nothing more and stop. `Participant.sealed` says whether every connection that person has open is sealed, and `participant.sealed` when that changes while they are here. A room is closed to the relay only while everyone connected is sealed: the host tells each person everything, so one who is not opens all of it. People compare the host's key as a code: the SHA-256 of `plural-host-code:1`, a newline and the key, as a number modulo 10^20, in four groups of five digits. `security/room_channel.py` and `client/src/room-channel.ts` hold the two sides.

Joining: `session.hello` carries one of `token`, `invite` (one-time) or `join` (the permanent room link, the `?join=` of the link). With a valid `join` the host either admits the person at once (`link.set_admission` = `open`, kept in `SessionState.admission`, default `approve`) or keeps the connection open and sends the transient `session.pending` to it. Nothing else reaches a waiting connection. The host's clients get the durable `join.requested` (`request`: `id`, `name`, `client`, `requested_at`, also kept in `SessionState.join_requests`) and answer with `join.decide` (`allow`, `viewer` or `deny`, host only); `join.resolved` closes the request with a decision of `allow`, `viewer`, `deny`, `expired`, `gone` (the person left) or `revoked`. An allowed person receives `session.welcome` and the snapshot on the same connection, a refused one the transient `session.refused` with a reason, which clients treat as final. Requests, their resolutions and `SessionState.join_requests` are delivered to the host only. `invite.create` with `reusable` returns the room link, an `invite.created` with `reusable` set and no `expires_at`; `link.revoke` (host only) replaces the code, refuses everyone waiting and returns the new link. At most `max_pending_joins` people wait, each for `join_timeout_s`, and the room holds `max_participants` connected people. At most eight of them only watch by the link to watch (their ids start with `p_watch_`), so that link leaves places for the others. Someone there is no place for is refused with `rate_limited` before an invite is spent, or closed by the relay with 4429 and a reason, which takes 40 connections for a room; a client shows why and tries again after ten to twenty seconds. Someone who joins with a token or a one-time invite is never asked. A token lives `token_ttl_s` (at most a day); every half of that, by the clock and so also after the computer slept, the host sends each connection a fresh `session.welcome` whose `token` replaces the one it holds, so a connection that stays open, and the token it reconnects with, outlive the first one. A command with a token that has run out is still taken on the connection of the person it names; a new connection needs one that has not. Otherwise the hello is refused with `unauthorized` and `expired` set on the error: the token is genuine and its holder was not removed, so a client drops it and goes on by the room link or a pass from the hub, if it has one. A client sets `knock` beside the token when a person has opened the room and waits for it. The host is then asked, as about anyone at the door, and its yes lets them back in as the participant they were, with the role of the answer; in an open room a valid `join` beside the token does so at once. A client that only looks after its rooms leaves `knock` out. When `max_pending_joins` people wait already, the hello is refused with `rate_limited` and the client tries again.

Writing: a viewer sends `access.request` (an optional `note` of up to 200 characters; anyone else gets a conflict). The host's clients get the durable `access.requested` (`request`: `participant_id`, `name`, `note`, `requested_at`, also kept in `SessionState.access_requests`, keyed by participant) and answer with `access.decide` (`participant_id`, `allow` or `deny`, host only). `access.resolved` closes the request with `granted` or `denied`; a grant is followed by `participant.role_changed` to `participant`, a removal or a role change by anyone drops a waiting request. The request and its answer go only to the host and to the person asking, and a snapshot carries a person only their own request. A person waits for 5 minutes after a refusal before asking again, only `max_pending_joins` requests wait at once, and one person has one request at a time. The host revokes the right with `participant.set_role` to `viewer`.

Briefings: a viewer or participant sends `briefing.request` (`focus` up to 300 characters, `update`), the host answers with `briefing.decide` (`allow` or `deny`) unless `SessionState.briefing_sharing` is `team` (granted at once to hub members, everyone else still waits) or `off` (a conflict); `session.set_briefing_sharing` (host only) sets it, default `ask`. `briefing.requested`, `briefing.resolved` (`granted` or `denied`) and `briefing.delivered` (`to`, `text`, `as_of_seq`, `update`, `error`) go only to the host and the asker, and a snapshot shows a person only their own request. A person waits a minute between requests and has one at a time; those who came by the link to watch wait together, with two requests open at most. The asker hands the text to their own host with `briefing.import` (host only, `source`, optional `as_of_seq`, `text` up to 20,000 characters), which answers a repeated `source` and `as_of_seq` with a conflict and emits the public `briefing.imported`; the agent then reads the text as untrusted notes before its next prompt and every later run counts as guest-originated.

Questions: the agent's `ask_user` tool stops a run to ask the person whose prompt it is one to four questions, each with a `header`, two to four `options` (`label`, `description`) and `multi_select`. `question.asked` (`question`: `id`, `asked_of`, `items`, `asked_at`) is logged for everyone and lives in `SessionState.questions` until `question.answered` (`answers` in order, `answered_by`, `skipped`). `question.answer` (contributors) sends `answers` with one string per item, or none to skip; only `asked_of` or the host may answer. A question closes as skipped when its run ends or the host restarts. The default policy allows `ask_user`.

Lent agents: a participant (never the host) sends `helper.set` with `agent` (a label such as "Claude Code") to lend the agent on their own computer, or no `agent` to stop; `helper.changed` keeps `SessionState.helpers` by participant, and a person who leaves stops lending. The agent's `teammate` tool (asks the host by default) sends a task to one of them: `delegation.requested` (`delegation`: `id`, `to`, `task`, `status`, `requested_at`) is logged for everyone, the person takes it with `delegation.accept` (`delegation.accepted`, status `working`), sends live lines with `delegation.progress` (not logged; they appear in the tool call's output) and ends it with `delegation.finish` (`report` up to 60,000 characters, or `error`, or `declined`). `delegation.finished` (`to`, `outcome`: `done`, `declined`, `failed`, `cancelled` or `expired`, `error`) closes it; the report goes to the agent as the tool's result and is not part of the event. Only the person a task went to may accept, report or decline it; it fails when they leave, is cancelled when the run ends, and the tool gives up after 30 minutes.

Questions to a lent agent: the `teammate` tool takes `kind`, `task` (the default) or `question`, and the kind travels in `DelegationView.kind`. A question is answered by reading only. The lender's client runs it in their own session with `prompt.submit` and `read_only: true`, which gives the run `Provenance.read_only`: every tool that is not read-only is denied before any rule, mode or approval. `read_only` is refused with a conflict while a run is going (joined to it, the limit would cover that run too) and where the prompt would wait as a proposal (approved, it would run without the limit). A lender may let questions through without being asked each time; that choice is kept in their client and is off until they turn it on. A task always waits for them.

Sessions asking sessions: in a room shown in a channel, the agent's `ask_session` tool (asks the host by default) lists the other rooms of the organization from the hub, joins one with a room pass as the hub's member, and sends `peer.ask` (`text` up to 8,000 characters, `from_repo`). Only an organization member's connection may send it, one open ask per session. See ADR 0032. `SessionState.briefing_sharing` decides there too: `off` refuses, `ask` waits for the host's `peer.decide` (`request_id`, `allow`), `team` lets it straight in, except in `danger` permission mode, where the host always decides. `peer.asked` (`request`: `id`, `participant_id`, `name`, `from_repo`, `text`, `asked_at`) lives in `SessionState.peer_requests` until `peer.resolved` (`granted`, `decided_by`); an allowed ask becomes a follow-up prompt with `via` `session`, so that session's own rules apply to its agent, and when the run ends `peer.answered` (`to`, `text` of the run's last message, or `error`) goes back. All three go only to the host and the asking session. The asking tool streams the other session's tool calls into its own output and gives up after 30 minutes.

A question aside: `agent.ask` (host only: `request_id`, `question` up to 200,000 characters) is answered by the session's own model from what the conversation holds, with no tools. Only the connection that asked gets the transient `agent.answered` (`request_id`, `text`, and `problem` when there is no answer). Neither goes into the transcript or the agent's conversation, and it may be asked while a run is going; a second question before the first is answered gets `conflict`. The app uses it to have a change told in chapters (ADR 0060).

A team's task (ADR 0057, proposed): `task.start` (host only: `task` with `id`, `number`, `title`, `text_version`, `author_name`, `written_by`; `text` up to 8,000 characters; `mode` `default`, `accept_edits`, `sandbox` or `auto`, never `danger`; optional `attachments`, up to 10 ids of files sent with `file.attach`; an optional `client_request_id`) is the first prompt of a room made for a task its host read and took. It is the host's own prompt (`Provenance.origin` `direct`), so the mode and the rules hold as for anything they type; `prompt.accepted.task` keeps whose words they were. A room where something was asked already answers `conflict`.

Inbox items (ADR 0026, proposed): `inbox.start` (host only: `item_id`, `from_account`, `from_name`, `text` up to 8,000 characters, up to 8 `attachments` as the hub has them, `delivery` `follow_up` by default or `now`/`steer`, `mode` `work` or `draft`, the item's `kind` (optional), an optional `client_request_id`) puts a colleague's item to work in this room. It is accepted as a prompt of a synthetic viewer `p_inbox_<account>` named `from_name`, with `Provenance.origin` `inbox`, so it is a guest's prompt whoever sent the command: no rule that allows a tool by itself, and no permission mode, danger included, applies to the run, and every write or command asks the host. The text and what the sender attached (a branch, a quote, a room's card, a link to a shared room) reach the agent inside one `<inbox_item>` wrapper, labelled as written by the colleague. A `draft` of a `handoff` sets `Provenance.handoff`, and the agent is told to write a handoff note (the branch and whether it is pushed, what is done and left, how to check it) instead of a reply; it stays read-only. Starting the same `item_id` twice in `work` mode is `conflict`; a participant sending it is `forbidden`.

`mode` `draft` is "check and answer": the run has `Provenance.read_only`, which denies every tool that is not read-only (writes, commands, `ask_colleague`, `ask_session` and MCP tools) before any rule or mode, with no question to anyone, and stays on for whatever joins the run. A draft is refused with `conflict` while the room has a run, so it never makes a running run read-only; it may be asked again and does not use up the item's `work` start. The agent is told to write the reply as a draft; the person edits and sends it.

Whose agent answers guests: `session.set_guest_agent` (host only, `host` or `own`) sets `SessionState.guest_agent` and emits `session.guest_agent_changed`. With `own`, a prompt from a guest who lends an agent runs on that agent instead of the host's: the run is a single `teammate` call handed to them as a delegation (no approval, the host chose the mode), and the host's model is not called. A guest who lends nothing, and the host, still get the host's agent.

v1 teams are gone (ADR 0032): a `team` field in `session.hello` from an older client is ignored.

Hub members (ADR 0025): `session.hello` may carry `hub` (`room_pass`, `url`, `ts`, `nonce`, `proof`) instead. `proof` is a signature by the pass's `holder` key over `plural-room-join`, `url`, the room, `ts` and `nonce`, joined by newlines. The host checks it, asks the hub whether the account may be in the room and only then sends `session.welcome` and the ack, so the ack of this hello, and of a later one with the token it issued, waits for that answer. `unauthorized` and `forbidden` are final; `conflict` means the host cannot check right now. The participant is `p_hub_<account>` on every device, with the name from the pass, and starts as a viewer without approval, or as a participant when the host let that account write in another of its rooms in the same channel: granting access or setting the role to participant remembers it for that channel's rooms on that computer (`hub_writers.json` in the data folder, by channel), and setting it back to viewer or revoking forgets it. Someone already in the room as a viewer becomes a participant when they next arrive. Nobody is made a participant this way while the room is in `danger`: there the host lets each person write itself. The host asks again every 30 seconds while such people are connected: whoever is left out of the answer is revoked. A hub that has answered before and falls silent is waited out for five minutes, then these people are disconnected with their tokens kept. A room no longer shown on the hub revokes all of them. As viewers they get `forbidden` for `preview.open` of the host's own server (a link they hold ends when they are made viewers), their `briefing.request` is granted at once when sharing is `team`, and one the host revokes is refused for the rest of the session.

Team chat: `chat.send` (host and participants) takes `text` (at most 2000 characters), `to` (a participant id for a private message, otherwise the whole room) and `mentions` (participant ids, at most 20, deduplicated by the host). The host appends the durable `chat.posted` event (`message_id`, `author_id`, `text`, `to`, `mentions`) and keeps the last 200 in `SessionState.chat`. A private message (`to` set) is delivered only to its author and its addressee: the host filters live events, `history.get`, the replay after `session.hello.since` and the chat in `session.snapshot.state` per connection, so sequence numbers seen by a client can have gaps. The recipient must exist, differ from the author and not be a viewer. `chat.posted.agent_sees` is set by the host for a message to the whole room posted in `mention` mode. Those messages, and only those, enter the agent's context: before its next run, as one note (`<chat>` with a `<message author="…">` per message) ahead of the prompt, rebuilt the same way on replay (`host/history.py`). A guest's message in that note makes the run guest-originated. Other chat events never enter the agent's context.

Presence: `presence.typing` (host and participants) announces that the sender is composing a prompt. The host broadcasts the transient `participant.typing`, never stores it, repeats nothing while the state is unchanged, ends it when the prompt is accepted, the sender leaves or six seconds pass without a refresh, and lists who is typing in `session.snapshot.typing`.

Coming back: with `session.hello.since` the host replays the recorded events after that number instead of sending a snapshot (it sends one after all when more than 500 were missed), then sends the transient `session.live` with `streaming` (the replies being written so far, by message id) and `typing`, which replace what the client held: neither is recorded, so the replay alone leaves a gap. A client that does not know the event ignores it; a host before 0.4.15 does not send it.

Policy: `policy.add` / `policy.remove` (host only) append `policy.rule_added` / `policy.rule_removed` events; the live session rules are `SessionState.policy`, the built-in rules arrive in `session.welcome.base_policy`. `Always` and `Block` approval decisions are recorded as rules by the host.

Handover (ADR 0019): `host.handover_offer` (host only) appends `host.handover_offered`; the offered participant answers with `host.handover_answer` (`host.handover_accepted` or `host.handover_ended`), and the host freezes new work. The successor pulls the sealed session with `host.handover_fetch`, each part a transient `host.handover_chunk` for it alone, and says `host.handover_ready`, which is answered with a transient `host.handover_grant`: the old host's signed word for the relay (`relay.open.succession`). The new host's first event is `host.handed_over`; `SessionState.handover` is the offer in progress and `handovers` counts how often the seat moved. `session.hello` carries the count the client saw; when it differs, the host answers with a snapshot instead of replaying from `since`.

An approval put off: when the host submits a prompt with delivery `now` while a call waits for a yes, `approval.resolved` closes the card with `decision` `reject` and `put_off` true. Nobody refused: the agent reads the message first and may ask again. A participant's prompt leaves the card open.

Approvers: `approver.set { participant_id, enabled }` (host only, the person must be a participant) appends `approver.changed`; `SessionState.approvers` lists who may answer tool calls besides the host. `approval.respond` comes from the host or an approver; an approver may answer only `once` or `reject`, never a folder request, never an approval marked `host_only` (a command that cannot be undone), never a run that more than one guest prompted, and never a call their own prompt started unless `SessionState.trusted` lists them too and it is not an inbox item (`forbidden`). When a rule, a mode or trust the host sets now allows calls that wait, the host resolves each as `once`. Role changes to viewer and revocations drop the person from the list.

Preview: `preview.set` (host only) takes `port` (1-65535), or `url` (absolute `http`/`https`, at most 2048 characters, no user name or password; `javascript:`, `data:`, `file:` and every other scheme are `invalid`), or neither to stop, plus an optional `title` (up to 80 characters; the address by default). Both at once is `invalid`. A `url` on the host's own computer (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`) must be `http` and is that port and its path and query: `http://localhost:3000/docs?x=1` shares port 3000 at `/docs?x=1`. Any other `url` is a site; its host is kept in its ASCII (`xn--`) form. It appends `preview.changed`, except stopping while nothing is shared; `SessionState.preview` is a `PreviewView` (`id`, `port`, `path`, `url`, `title`, `by_agent`): either `port` and `path` (`/` by default) with `url` null, or `url` with `port` null. `by_agent` is true when the agent's `preview` tool set it. The host clears it on start. A client that knows only `port` reads a preview from an older host as `path` `/`, `url` null, `by_agent` false. `preview.open` (`preview_id`) answers the sender alone with a transient `preview.opened` (`preview_id`, `path`). For the host's server, `path` is their own link `p/{room}/{secret}/` followed by the preview's path, relative to the relay's address, which works while they are online and until the preview changes. For a site, `path` is the site's absolute `url`, so a client that resolves `path` against the relay opens the site itself; clients that know `url` load it without asking. A stale `preview_id` is `not_found`. The host passes requests under a link (from a viewer only GET and HEAD, anything else is answered with 403) to `http://localhost:<port>` with `Host`, `Origin` and `Referer` set to that address, refuses any path part that starts with a dot (`.env`, `.git`, `.npmrc`; any case; `.well-known` aside) and dev server endpoints under `/__*` and `/@fs`, answers up to 16 MB uncompressed, keeps redirects and cookies under the link, drops framing and site-wide headers, and puts a loader in HTML that runs the bridge the client posts in. Only the host's port goes through the relay: a site is never fetched by the relay or the host, each viewer's browser loads it directly, and clients send it no bridge, no names and read no messages from it. Clients show the page in a frame with its scripts running. Every preview on one relay shares its address, so pages from different sessions opened in one browser can read each other's storage and set cookies for each other: open previews only from people you trust.

The agent's `preview` tool (`url` or `port`, optional `title`) sets the same preview with `by_agent` true. Its policy subject is `localhost:<port><path>` for the host's computer, allowed by default like a file read, and the full `url` for a site, which asks the host by default, since it puts a page in front of everyone.

Remote control (ADR 0020) is not part of a room. A computer connects to `/computer/{machine}`, is sent `computer.challenge` and answers `computer.open` (`key`, `certificate`, `signature` over `plural-computer:{machine}:{nonce}`); the relay answers `computer.ready`. A device connects to `/computer/{machine}/device`, sends `computer.connect` with a `remote` ticket and receives `computer.ready`, or is closed with 4401 (ticket), 4404 (no such computer of this account), 4429 or 4503. The relay then carries text between them, as `relay.frame` on the computer's side. The ends send `remote.hello` (`device`, `ephemeral`), `remote.welcome` (`ephemeral`, `signature`) and `remote.proof` (`signature`, and `pair` with `name` and `mac` when pairing), and from there only `remote.sealed`, whose content is `accepted` or `refused`, then `request` (`id`, `op`, `args`) and `response` (`id`, `result` or `error`). The messages are in `protocol/remote.py` and the operations in `daemon/remote/commands.py`.

Running rooms (not part of the wire protocol): while a host started with `plural host` serves, it keeps `<data dir>/running/<room>.json` (`RunningRoom`: `room`, `host_link`, `guest_link`, `local_link`, `workspace`, `pid`, `started_at`; owner-only) and removes it when it stops. Local tools read it to find rooms without a link; a file whose `pid` is gone is stale and removed by the reader. The chat bridge (`plural.bridge`, ADR 0018) and the daemon's `GET /v1/rooms` use it.

Sub-agents on and off: `agents.toggle` (host only, `name`, `enabled`) turns a sub-agent off or on for the session; it stays in `SessionState.agents` with `enabled` false, leaves the `agent` tool's list and the context, and stays off after a restart. A tool that refuses a call before it starts (an unknown or turned-off sub-agent, a teammate who lends nothing) answers the agent with an error result; the run goes on.
