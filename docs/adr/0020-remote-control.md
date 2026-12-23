# ADR 0020: controlling a computer from another device

Status: accepted.

## Context

The daemon of ADR 0014 starts rooms for the web page, but only for a page on the same computer: it
listens on loopback. A person away from the keyboard can open a room link they already have and
nothing else. We want a phone, or any other browser, to see what runs on the person's computer, continue
a session, start one, and open it. Rooms already work from anywhere through a relay; what is missing is
a way to reach the daemon.

This is the ability to run commands on a computer from the internet, so a stolen web account alone
must not grant it.

## Decision

- **The daemon connects out.** While remote access is on, it keeps a WebSocket to the computer's relay
  at `/computer/{machine}`, where `machine` is derived from the host key as the accounts service derives
  it. No port is opened. A device connects to `/computer/{machine}/device`.
- **The relay only joins one account's two ends.** A computer shows its certificate (ADR 0013) and signs
  a fresh challenge; a device shows a ticket with `aud: "remote"`, accepted once. Another account's
  computer answers as one that is not there. A relay without an accounts service offers none of this.
- **Trust comes from pairing, not from the account.** The computer shows a link whose fragment holds its
  public key and a secret that works once, for five minutes. The device proves it read the secret, and a
  person confirms the device on the computer. Paired devices are listed in the computer's data folder.
- **Whatever widens access is confirmed at the computer**, in the system's own dialog (osascript, or
  zenity): turning remote access on, sharing a folder, pairing. A web page, even the real one gone
  wrong, cannot answer it. `plural remote` does the same from a terminal, for a computer without a
  screen.
- **The channel is sealed between the device and the daemon.** Each side makes an X25519 key for the
  connection and signs the handshake with its long-term Ed25519 key: the computer with its host key,
  the device with the key it paired. HKDF-SHA256 gives an AES-256-GCM key per direction; the nonce
  counts messages, so a repeated, dropped or reordered one does not open. `security/channel.py` and
  `client/src/remote/channel.ts` share test vectors.
- **A device may ask only what is on a list** (`daemon/remote/commands.py`): look at projects, agents,
  teams, running rooms and saved sessions; start, continue and stop a room; change a room's agent by
  preset and model. An unknown argument is refused. It cannot name a path, a relay or a server address,
  or touch keys, installs, sign-ins, settings or devices.
- **Projects, not paths.** A device sees and works only in folders shared with it, with links resolved,
  and in the worktrees of sessions cut from them (ADR 0044).
  The home folder and anything that holds it cannot be shared. A room started with `--local` is not
  offered. One that is only off the relay is listed among the sessions, and continuing it turns the relay on
  (ADR 0038).
- **One host per session.** A host locks its session and announces itself in `<data dir>/running/`.
  Continuing a session that already runs, in a terminal or another app, hands that room back instead of
  starting a second host.

## What stays open

- The relay sees room content, the host token among it, as it does today. Sealing the control channel
  does not change that; sealing rooms is a later decision.
- A paired device holds the host's rights in a room it opens, the permission modes included. Narrowing
  them needs a change to the host's own rights.
- The web client is served by a third party. Whoever replaces its code can use the device's key while
  the page is open. The key cannot be exported.
- Revoking a device closes its connections and stops the daemon's rooms it was given. A host token it
  holds for a room started in a terminal works until it expires, at most a day: restart that room.
  The daemon remembers which rooms it gave out only while it runs, and its rooms end with it.
- The computer has to be awake and the daemon running. Keeping it so at login is a separate decision.

## Rollout

1. Accounts service: `POST /tickets` accepts `aud: "remote"`.
2. Relay.
3. Host release.
4. Web client, built with `VITE_REMOTE=true`. Without it the page offers nothing of this.

An older relay answers the computer's address with an error; the daemon logs it and tries again rarely.
