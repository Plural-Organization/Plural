# ADR 0038: a room has a door on its own computer, and the relay is turned on and off under it

Status: accepted

## Context

A host was reached in one way, chosen when it started: through the relay, or directly. Almost every room went through the relay, so a person alone with their agent saw its answer travel from their computer to the relay and back.

The same stream (20 pieces a second, three one-minute runs) was sent to a local room and a relayed one at once from one laptop. The local room had no gap over 150 ms. The relayed one had 160, of which 37 were over 300 ms. The relay itself answered in 4 ms: the delay is the person's connection. Such rooms also take the relay's places and show it text nobody else is meant to read.

## Decision

- **Every host listens on this computer.** A host on a relay also opens a loopback port the system picks. `local_link` is the host's link there. It is in the `ready` line, the daemon's answers and the room's file in `running/`, and is not sent to paired devices.
- **`host_link` and `guest_link` keep their meaning:** where the room is reached now. That is the relay while it is on, else this computer. Clients that know only these work as before.
- **The relay is a switch.** `relay_on` and `relay_off` on the host's control channel, and `PUT` and `DELETE /v1/rooms/{room}/relay` on the daemon, turn it on and off. The agent, the run and everyone on the local door go on.
  - Links change only once the relay has taken the room in. If it does not within ten seconds, the room stays as it was and the caller is told why.
  - Turning it off lets go everyone who came through it. Their tokens and the room link still work if it is turned on again. Withdrawing the link or removing a person is what shuts them out for good.
- **A room starts off the relay when its client asks.** `relay_on_request` in the daemon's start, resume and import (`--relay-on-request` for a host) keeps the room on this computer until the relay is turned on. The desktop app asks for it. A browser page, a paired device, the terminal client and an older app do not, and get a room on the relay.
  - A room others come to starts on the relay anyway: one shown in a channel, one being taken over, and one that was on the relay when it last ran. A session from before this was remembered counts as that if someone else was ever in it.
- **The desktop app uses `local_link`,** also while the room is shared. Copying an invite or the room link turns the relay on first.
- **A paired device brings a room onto the relay** by resuming it. A `local` room stays here whatever the device asks.
- **Limits are on what is shared.** The relay counts the rooms on it: 20 for an account, 5 for an address without one, 10 guests in a room. A computer may run 30 rooms at once, which is a fuse and not a quota. The app asks which session to end only there.
- **Not while others depend on the relay.** A room shown in a channel and a room whose successor has accepted the host cannot be switched.
- **The chat bridge uses the local door,** for the owner and the people in the chat, so the switch does not touch it.
- **A room started to stay on this computer** (`local`) is opened to others only by an app here, not by a web page.

## Consequences

- A person alone with their agent needs neither the relay nor an account with it, and a bad connection no longer holds the text up.
- Sharing a running room in a channel still restarts its host: the channel's admission, context, connectors and skills are put together when a host starts.
- Any program or page on this computer can knock on the loopback port. It needs what the relay's address needs: a token, an invite or the room link's secret. Origins are not checked.
- A preview of a dev server is still served only by the relay. The desktop app's host opens the server itself, so only a browser page needs the relay for it.
- After a handover the old host's `local_link` is gone with its process. A client that came in there goes on through the relay link, as the desktop app does.
