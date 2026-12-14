# ADR 0040: finding a room: a short sidebar, rooms beside the channel's chat, one board, and quick switching

Status: proposed

## Context

A channel in the sidebar lists its rooms under its line, all of them, the offline ones folded into "N more offline" (`ChannelBlock`). With a few people that reads well. With a team of ten and a few rooms each it does not:

- Rooms of different people sit in one list, so whose room is whose is read from a small avatar.
- A person's own rooms are spread over the channels and mixed with everyone else's.
- What waits for the person is not told apart from what merely runs.
- The list grows with the team, and the sidebar is the narrowest column there is.

Two places already show the same rooms in other ways:

- A channel's page is its chat, with the organization's people down the right edge, online first (`ChannelChat`).
- Mission control shows every session this computer is in, in lanes by what it needs: waiting for this person, running, the rest (`MissionControl`, `state/mission.ts`).

There are also two sources of truth about a room:

- **The hub's `SharedRoom`**, for every room in a channel:
  - `owner_account_id`, `status` (`running`, `waiting`, `idle`, `offline`, `archived`), `activity`, `visibility`, `entry`, `updated_at`;
  - pages of 100.
- **Mission's `Card`**, only for rooms this computer hosts or has joined:
  - approvals, questions and join requests;
  - `isHost`, `doing`, `lastActivity`.

The hub's `waiting` says that a room waits, not for whom.

Moving between rooms is slow: the sidebar is a long list, ⌘K finds a room by its title, channel and repo but not by its people, and nothing remembers the rooms opened last.

## Decision

The sidebar is for going somewhere. Sorting through rooms happens where there is room for it.

### The sidebar

From the top:

- **Waiting for you.**
  - Contents: rooms where this person is asked something they can answer: an approval or a join request in a room they host, or a question in a room they are in.
  - Built from `Card` only, since the hub cannot say whom a room waits for. A guest's room waiting on its host is not here.
  - At most five, then "N more", which opens mission control.
  - Hidden when empty.
  - The only block whose order moves: the oldest wait first.
- **In progress.** One block in two parts, parted by a thin line and no second heading:
  - **This person's own rooms first,** marked by a line on their left edge.
    - Sessions on this computer that are not shared count as their own. They belong to no channel and would otherwise have no place.
  - **Then the rooms of others that this person is in,** each with its owner's avatar.
  - **What does not get in:**
    - a room only opened to look at, not taken part in, is reached through ⌘K and Ctrl+Tab;
    - so looking around does not fill the block.
  - **Order:** in each part, by when the room came in, a new one at the bottom.
    - It does not move when an agent changes state; the dot changes, the row stays.
    - That is also what keeps ⌘1–⌘9 on the same rooms.
  - **What leaves:**
    - This person's own rooms leave when archived.
    - A room of another person leaves when this person leaves it, or closes its row (×).
  - **Length:** at most twelve rows, then "N more", which opens mission control filtered to "in progress".
- **Channels.**
  - One line each, in the person's own order.
  - On the line:
    - a dot and a count when rooms run;
    - a badge for rooms that wait for the person or finished unseen, each room counted once however many blocks show it.
  - Muted channels go last.
  - The rooms are no longer listed under the line.
- **Direct messages**, as now.

### The channel's page

The chat stays in the middle.

The column on the right becomes **People and rooms**:

- **Its order:**
  - this person first, with their rooms here;
  - then everyone with a live room, each with their live rooms under them;
  - then everyone else as a row of avatars, "+N not active".
- **Within it:**
  - A person's row folds, and what is folded is kept on this computer, like the sidebar's folds now.
  - More than three rooms of one person show three and "N more".
  - People are ordered by their last activity, not by status, so rows do not jump while an agent works.
  - Nothing reorders while the pointer or focus is in the column.
- **At its foot,** "All rooms in this channel" opens mission control filtered to the channel.
- **When space is short:**
  - When a topic is open beside the chat, or the window is narrower than about 1000 px, the column folds to a strip of avatars with their dots.
  - On a phone it is a "Rooms" tab in the channel's header.
- **A channel with no rooms** shows only its people and "Start a session here".

### Mission control

Mission control stays the one place to sort through rooms; no page per channel is added. It gains:

- a channel filter (all, or one channel), and "in progress";
- grouping by status (today's lanes) or by person, this person first;
- the channel on every card;
- the rooms of the organization in view from the hub, besides the `Card`s it shows now, so a channel's rooms can be seen there without joining them.

### One table of states

The app has one module that turns a room into the state everything shows: sidebar, column, mission control, ⌘K, tray, sounds.

| Shown | From |
|---|---|
| waiting for you | a `Card` with an approval, a question or a join request this person can answer |
| running | `running`, `connecting` |
| finished, not seen | it was running, is now idle, and this person has not opened it since |
| idle | `idle` |
| host offline | `offline`: can't be opened, marked by its own icon |
| archived | not shown |

- **Where a `Card` exists, it wins over the hub,** which can lag behind it.
- **"Finished, not seen"** is worked out on this computer from the time the room was last opened here.
  - What was already finished when the app connected is not new, as with the agent sounds.
  - It lasts until the room is opened, and only for the rooms in progress.
- **A state is never told by color alone.** Each has its own mark as well as its color.

### Access

- **A private room** shows its title, owner and state with a lock.
  - Opening it asks to come in.
  - `entry: "asked"` shows the request as already sent.
- **A hidden room** is shown only to its owner and the people they let in.
- **Counts** count only what the person can see.

### Quick switching

- **⌘K:**
  - With nothing typed, it shows the recent rooms, the last one first (so ⌘K Enter goes back), then what waits for the person.
  - A person's name finds their rooms: the owner's name joins what is searched.
  - `@name` turns into a filter on a person. It shows their rooms, then the rooms they are in.
  - `#channel` turns into a filter on a channel. Filters add up with words: `@tam #backend index`.
  - Backspace in an empty box removes the last filter.
- **Recent rooms** are kept on this computer: the last 20.
  - A room whose host is offline is shown greyed; picking it opens the next one.
  - A room the person can no longer enter is dropped.
- **Keys:**

| Keys | Does |
|---|---|
| Ctrl+Tab, Ctrl+Shift+Tab | step through recent rooms while Ctrl is held; letting go opens the one picked. The order does not change until then. |
| ⌘[ and ⌘] | back and forward through the rooms opened |
| ⌥⇧↓ | the next room waiting for you |
| ⌥↑ and ⌥↓ | the room above or below in the sidebar |
| ⌘1 to ⌘9 | the rooms of "In progress", in order |

- **Shift+Tab is not used.** It moves focus back, and keyboard users and the composer need it.
- **In a browser,** Ctrl+Tab belongs to the browser, and ⌘[ and ⌘] may be taken by its history. There, ⌘K with nothing typed does the job.
- **Switching keeps the composer's draft:** drafts are already kept per room (`session/drafts.ts`). Focus lands in the composer of the room opened.

### Data this needs from the hub

1. **The people in a room.** Without them "In progress" knows only the rooms this computer is connected to, and a room left behind is forgotten.
   - Until the hub has them, "In progress" is: owned rooms, unshared sessions, and the rooms of others joined from this computer (`Card`).
2. **The number of rooms in a channel, by state.** Today the app would count pages of 100 and be wrong past the first.
3. **When a person last opened a room** may move to the hub later, so "finished, not seen" agrees across computers. It starts on this computer.

## Consequences

- **The sidebar's length** no longer grows with the team: what waits, the rooms in progress, a line per channel.
- **Whose room is whose** is read on the channel's page, where there is width for it, next to the conversation about it.
- **Seeing what a colleague's agent does** takes a click into the channel, where before it was in the sidebar. ⌘K `@name` is the short way.
- **Moving the channel's rooms out of the sidebar** removes the room rows and their folds from `ChannelBlock`.
  - Their hover card and the ways in (`WayIn`) move to the column.
- **The column is wider than the sidebar,** so the agent's current step fits on the row.
- **One table of states** replaces the separate status dots of `ChannelBlock`, the lanes' own statuses and the sounds' own checks. A new state is added there once.
- **Mission control loads the hub's rooms** of the organization in view, which it does not today.
- **Recent rooms, folds and "last opened" are per computer** until the hub keeps the last of them.
- **The hub work** (people in a room, counts) is in the accounts repository, whose main deploys to production on merge. It is its own change and ships before the parts of the app that rely on it. Until then those parts use what the app knows.

## Order of work

1. **The table of states** in one module. Sidebar, mission control and sounds read it. Nothing on screen changes yet.
2. **Recent rooms and the keys** (Ctrl+Tab, ⌘[ ⌘], ⌥⇧↓), and ⌘K with recent rooms, owners, `@` and `#`.
3. **The column of people and rooms** on the channel's page, and its folded strip.
4. **The sidebar:**
   - "Waiting for you" and "In progress";
   - channels as one line;
   - the room rows leave `ChannelBlock`.
5. **Mission control:** channel and "in progress" filters, grouping by person, the hub's rooms.
6. **After the hub knows a room's people and a channel's counts:** "In progress" from the hub, exact counts.
