# ADR 0037: room traffic is sealed between each person and the host

Status: accepted. Amends ADR 0019 (handover) and ADR 0025 (joining through the hub). Builds on the sealed channel of ADR 0020.

## Context

Room traffic is encrypted only on the way to the relay. TLS ends there, or at a proxy in front of it, so the relay can read prompts, replies, files and private messages. ADR 0021 named end-to-end encryption of room traffic as the next large step.

Three facts shape the design:

- **The host is the centre of a room.** Every client talks to the host alone. The host checks permissions, filters private messages and keeps the log, so it has to read everything.
- **A client does not check which host it reached.** Its first message, `session.hello`, already carries a token, an invite, a join code or the hub's pass. Encryption helps only if the client knows the host's key before it sends that.
- **Most of the work exists.** Remote control (ADR 0020) already runs a sealed channel over the same relay: X25519 for each connection, an Ed25519 signature over the handshake, and AES-256-GCM with counted messages. It is written in Python (`security/channel.py`) and TypeScript (`client/src/remote/channel.ts`). Web Crypto in browsers, Electron and Bun has every primitive. The relay passes a guest's messages on without reading them, so its protocol does not change.

## Decision

**One channel per connection, between the client and the host.** There is no room key. Nothing has to be handed out when someone joins or changed when someone leaves: the host stops talking to a person it removed.

**The host proves its key before the client says who it is.**

1. The client sends a fresh X25519 key.
2. The host answers with its own fresh key, its host key, and a signature by the host key over the whole handshake, the room id included.
3. The client checks the signature, and that the host key is the one it expects. If not, it closes and sends nothing more.
4. Everything after that is sealed, `session.hello` first. Tokens, invites and passes are checked as today, but the relay never sees them.

The client stays anonymous in the handshake, because a guest with a link has no key of its own. Both sides use new keys for every connection, so a host key stolen later does not open recorded traffic.

The host key also signs remote-control handshakes. Rooms therefore use a prefix of their own, `plural-room:1`, in the signature and in the key derivation, so a signature made for one never passes for the other.

**Where the client learns the key.**

- **Links** carry it: `key=` in the host, invite and room links. Clients already drop the query before they connect. Links to the web app move the room link from `?join=` to `#join=`, so the web server does not receive it.
- **The hub** carries it: a room's card gets a `host_key` field. A computer's id on the hub is made from its key, so the hub accepts only the key of the computer that hosts the room, sent by that computer.
- **A key is remembered for each room.** After a handover, the new host shows the statement in which the old one named it (ADR 0019), and the client follows it without a question. The new host has to keep these statements; today each is used once. From then on the client knows the room by the new key only. Any other change of key stops the client and asks the person.
- **The room shows a short code** made from the host key, the same for everyone in it. People who compare it aloud know that nobody swapped the key.

**No way back to plain text.** A client that knows a room's key never connects without the channel. A host that publishes its key supports the channel, so the key is also the sign that it does.

**The seal sits in the transport.** The client's `Wire`, the Python client's connection and the host's two transports seal and open messages. The actor and the protocol's commands and events stay as they are. Direct connections are sealed too, so there is one path to test. The Python client covers `ask_session`, taking over a room, and the chat bridges.

**Message sizes stay as they are.** Sealing adds a third. The largest part of a file (2 MB) becomes 3.56 MB, and the relay takes 4 MiB (4.19 MB). The largest snapshot among 60 real sessions was 394 KB. A message over 3.1 MB before sealing is refused by the sender with an error.

## What stays readable

| Who | What they can still read |
|---|---|
| The relay | Room id, host key, the host's account, addresses, the number of people, sizes and times of messages |
| The relay | **Previews.** A browser loads them from the relay with ordinary web requests, outside the channel. Turning a preview on says so |
| The hub | Cards, channel chat, context, inbox, and questions between rooms. Plural answers in channels on the server (ADR 0033), so it has to read them |
| The host | Everything in its rooms, and its log on disk, as today |
| A chat service | What a bridge sends to Telegram or Discord |

The channel also has limits that the product must state:

- **For a room opened from the hub, the hub vouches for the key.** A hub that lied could name another one. The remembered key and the short code are what reveal it. A link from the host does not depend on the hub.
- **The web app is code that our server sends** each time it is opened. The desktop app and the terminal are not.
- **Keeping room logs on the hub** (`full` in ADR 0021) is not built. Whoever builds it either seals the logs with a key the hub does not have, or asks for consent that names the hub as a reader.

## Alternatives

- **One key for the room, or MLS.** They suit groups without a centre. Here the host reads everything anyway, and the key would have to change each time someone leaves.
- **TLS straight to the host, with the relay passing bytes.** A browser cannot accept a host's own certificate.
- **A Noise library.** It is a sound protocol, but it would add a dependency in both languages next to a channel that already works in both.
- **Trusting the first key seen, without links or cards.** It protects nobody on their first visit, which is when they send the invite.

## Rollout

1. **accounts:** the `host_key` field on a card. It ships first, because the hub refuses fields it does not know.
2. **Hosts and clients:** the channel, the key in links and cards, kept handover statements. A host still accepts clients without the channel, and the room marks them as not encrypted.
3. **The app and the terminal:** the encrypted mark, the short code, the question when a key changes, the note on previews.
4. **One release later,** hosts refuse connections without the channel. Links made before step 2 have no key and stop working; the host shares a new one.

Until step 4 the product says "encrypted between you and the host" only for rooms where everyone is on the channel.

## Consequences

- The relay stops being a place where prompts, files or tokens can leak.
- Every connection costs one more round trip, and traffic grows by a third.
- Sealing is asynchronous in browsers and messages are counted, so each side must seal and send strictly in order. Remote control already queues its sends this way.
- A web client served over plain `http` has no Web Crypto and cannot join, except on `localhost`. A self-hosted one needs https.
- A host that loses its key (a reinstall) looks like a changed key: people from the hub are asked once, and old links stop working.
- A handover statement does not expire for clients, because someone may come back days later. So a former host, or a successor named in a handover that was never finished, can still answer for the room if the relay helps it. It reaches only people who have not met the new host yet: after one connection to the new host, a client remembers the new key and refuses the old one. Anyone else can compare the short code.

Tests that must exist before step 2 ships: shared vectors for both languages; a relay that records everything and finds no plain text; a host with another key, which receives no token, invite or pass; a signature for remote control refused as a room's; a handover followed without a question, after which the former host is refused; a key change that stops the client.
