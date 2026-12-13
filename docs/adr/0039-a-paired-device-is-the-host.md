# ADR 0039: a second device of the host gets host rights after it is paired

Status: accepted; 0.4.10 ships the first part (see Rollout). Amends ADR 0020 (remote control) and ADR 0025 (joining through the hub). Builds on ADR 0037 (sealed rooms, 0.4.9).

## Context

A host who opens their own room from a phone appears in it twice. The computer is `p_host`, named after the computer. The phone came through the hub, so it is `p_hub_<account>` (`hub_admission.participant_id_of`), a viewer named after the account (`actor._arrival_admission`). The person cannot prompt, approve or change anything from the phone, and everyone else sees two people where there is one.

The hub cannot fix this by itself. Its pass proves an account, and the room would then hand the host's seat to whoever holds that account. That seat runs the agent on the host's computer. A stolen password, a broken accounts service or a hub that lies would be enough to run code there. ADR 0020 refused that for remote control, and the same rule holds here: **a stolen web account alone must not reach the host's computer.**

Most of the parts exist already, from ADR 0020:

- A browser makes an Ed25519 key that cannot be exported and keeps it in IndexedDB (`app/src/shell/keystore.ts`, key `remote-device`).
- Pairing shows a one-time secret on the computer, and the person says yes in the system's own dialog (`daemon/confirm.py`), which no web page can answer.
- The computer keeps paired devices in `<data dir>/remote/state.json`, and revoking one closes its connections (`RemoteLink.drop_revoked`).
- The desktop settings list them under "Paired devices" (`Computers.tsx`).
- ADR 0020 already says that a paired device holds the host's rights in a room it opens through remote control.

What is missing is the path in between: a paired device that opens a room from the hub, or from a link, is not known as that device.

## Decision

### The device key

- **The device makes its key; the computer keeps only the public half.**
  - Web and mobile web: the existing `remote-device` key, Ed25519, not extractable, in IndexedDB.
  - The desktop app on another computer: that computer's own host key (`security/keys.py`), which never leaves it.
  - The terminal client: the same as desktop.
- **Ed25519, not P-256.** Every key and every check in both languages is Ed25519 today: remote control, sealed rooms and hub passes. All the browsers the app supports have it in Web Crypto (Chrome 137, Safari 17, Firefox 129), and the app already refuses older ones. P-256 would add a second verify path on both sides for no gain. If a supported browser ever lacks Ed25519, P-256 is added as a second kind of key without changing the protocol: the key carries its kind.
- **One key per browser for this.** The browser also has a `hub-device` key, which the hub's pass names as its holder. That key stays the hub's business: the accounts service vouches for it, so it proves nothing about the device. Only `remote-device` is ever registered by a dialog on the computer.
- Signatures made for this use their own prefix, `plural-device:1`, so they never pass for a room handshake (`plural-room:1`) or remote control, which use the same keys.

### Pairing

- **There is one list of devices per computer:** `remote/state.json`. A device paired for remote control has host rights in this computer's rooms, and a device paired here can use remote control. It is one level of trust, because both run the agent on this computer. In the app the list becomes **"Devices with host rights"**.
- **Pairing is confirmed on the computer, and only there.** Two ways in:
  1. **From the computer.** As in ADR 0020: a link or QR code with the computer's key and a one-time secret, valid for five minutes. The person confirms in the system dialog.
  2. **From the room.** A device that signs in as the host's own account and offers an unknown key is held at the door, like a guest waiting for approval. The computer asks in the system dialog: *"New device: Safari, iPhone. Give it host rights on this computer?"* A yes pairs it and lets it in. A no, or no answer in two minutes, turns it away.
- **The hub's pass never pairs a device.** It only says which account is knocking, so that the second way is offered to the host's account and to nobody else. Any other account that offers a device key is ignored and admitted as today.
- **A host on a computer with no system dialog** (a server, a terminal over ssh) cannot ask. It refuses, and pairs only through `plural remote pair`.
- The question names what the device said it is. The computer cannot check that name. The dialog says so, and each device is listed with the time it was paired and the time it was last seen.

### Join

- **Host rights only on a sealed connection.** ADR 0037 has the client and the host make new keys for every connection, and the host signs the handshake. The device signs that same handshake:
  `plural-device:1:join\n` ‖ room ‖ host key ‖ guest ephemeral ‖ host ephemeral.
  The host's fresh key is the challenge. This costs no extra round trip, and the signature is useless on any other connection, so there is no replay window to guard.
- `session.hello` gets a `device` field: `{key, signature}`. It is checked before anything else in the hello:
  - The key must be in the list and not expired.
  - The signature must cover this connection's handshake.
  - The connection must be sealed. A device proof on a plain connection is refused, not ignored.
- **The device proof alone decides host rights.** The hub's pass may come with it, as it does today. If it does, it must name the account the device was paired under, or the join is refused. That catches a device in the wrong person's browser profile. The hub is not asked about this person, and a hub that is down does not keep the host out of their own room.
- **The token a device gets is bound to its key.** `session.welcome` carries a host token with a `device` claim. The host accepts that token only together with a fresh device proof by the same key. Stolen alone, it is worth nothing, and revocation needs no wait for it to expire. Remote control no longer hands a device the host's own token: its host link names the room and the host's key only, and the device proves its key in the room like any other time. This closes the gap ADR 0020 left open, where a host link worked for up to a day after its device was revoked, and revoking no longer has to stop those sessions.

### Revocation

- **"Devices with host rights"** on the computer, in the desktop settings and in `plural remote devices`, lists each device: its name, when it was paired, when it was last seen and when it expires. Revoke is one button.
- **Revoking drops the device at once, everywhere.**
  - The daemon removes it from the store and closes its remote-control connections, as today. The sessions the device opened keep running: their hosts shut it out themselves.
  - Every host with a device connected looks at the list's file once a second and reads it again when it changed, and every 30 seconds anyway for devices that lapse. A revoked or lapsed device's connections close, and its token is refused from then on.
  - The file is the one source: the daemon, `plural remote` and a host started in a terminal all see the same change, with no message on the control channel to miss.

### Limits of the web

- **A web device's pairing expires after 30 days.** After that the device asks again, the same way it did the first time. The desktop app and the terminal do not expire, because their key sits in a file of their own computer and not in a page our server sends. Devices paired before 0.4.10 are taken as web devices and get 30 days from the upgrade.
- **Clearing a site's data deletes the key.** The device has to be paired again. The old entry stays in the list until it expires or is revoked.
- **Danger mode stays on the desktop.** A device connection cannot:
  - switch a room to `danger`,
  - add someone to the participants the host trusts like danger mode,
  - answer an approval that would turn it on,
  - while the computer has danger on, let anyone write: make them a participant, let a knock or a request in, open the room or invite a participant.

  This is checked for each connection, not each participant, because the computer and the phone are now the same participant. Nobody, the computer included, makes another participant the host: only a handover moves the seat.
- **Danger mode is not the only way to run commands.** A device is the host, so it can still switch to `auto`, add an allow rule or an MCP server. Each of those runs something on the computer without asking it. What a device does is the host's own act: pair only devices that are yours.
- The web app is code our server sends (ADR 0037). Whoever replaces it can use a web device's key while the page is open. A key that cannot be exported, the 30 days and the list on the computer limit the damage. They do not remove it. The product says this next to the list.

### Who the person is

- **One person, one row.** A device with host rights joins as `p_host`, the participant the computer already is, with one more connection. The row shows a mark for each device that is connected.
- **The host's own account never gets a `p_hub_` row.** Through the hub it is either a paired device, so `p_host`, or a device waiting to be paired. A `p_hub_<account>` row left in an older room's log stays as history.
- The hub does not sweep `p_host`: `account_of("p_host")` is None. That is what this ADR intends. The hub can neither grant host rights nor take them away. Removing the host's account from the organization takes the room off the hub. It does not take a paired device off the computer.
- Each connection still reports whether it is sealed (`participant.sealed`, ADR 0037). A paired device is always sealed, so it never makes the host's row "not encrypted".

### How this fits sealed rooms (0.4.9)

- The device proof needs ADR 0037's channel: its transcript is the challenge. So 0.4.10 needs 0.4.9's channel on both sides. The device field is added to `session.hello` next to it.
- 0037's step 4 (hosts refuse connections that are not sealed) is not needed for this. A device proof is refused on a plain connection from the first day.
- The short code 0037 shows stays the check of the host's key. This ADR adds the check of the device's key, in the other direction.
- After a handover (ADR 0019) the new host has its own list of devices. The old host's devices are not carried over: the seat changed hands, and so did the computer.

## Threat model

| Who | Without this ADR | With it |
|---|---|---|
| The relay | Sees sealed bytes (0037) | The same. It cannot make a device proof, because it holds no device key |
| The hub or the accounts service, broken or lying | Can let any account in as a viewer | The same. It cannot make anyone the host: no key it controls is on the computer's list |
| A stolen password | Viewer in the organization's rooms | The same. To pair, it would still need a yes on the computer |
| A stolen phone, unlocked | Viewer | Host until revoked or 30 days pass. Revoking acts at once |
| Our web server, compromised | Can read what the page shows | Can act as the host from a paired browser while it is open, which includes running commands through `auto`, rules or MCP servers. The key cannot be exported. Danger mode stays out of reach |
| A person at the computer who says yes by mistake | — | The device can act as the host until revoked. The dialog names the device and says the name is the device's own claim |

Not covered:

- A computer that is already compromised.
- A person who says yes to a device that is not theirs.

## Alternatives

- **Trust the hub's pass for the host's own account.** Simple, but it turns any break-in to the accounts service into remote code execution on every host.
- **A second list just for rooms.** Two lists of the same trust would drift. A device revoked from one would keep the other.
- **P-256.** See above.
- **The device signs a timestamp and a nonce,** as the hub proof does. It needs a replay guard and a clock, and gives less than signing the sealed handshake.
- **Keep two rows, and mark one as "also the host".** The rights would still differ between them, so the bug would stay.

## Rollout

What 0.4.10 ships: a browser paired with the computer joins its rooms as the host, and pairs either way in.

- From the computer: Settings > Computers in the desktop app, with a QR code and a link to the hosted app.
- From the room: a browser that comes in through the hub always offers its key, with the name it gives itself. If the pass is the computer's own account (the one its certificate names) and the key is new, the host asks in the system's dialog. While it asks, the device sees "Confirm on your computer", and its hello waits up to two and a half minutes. A yes pairs it under that account, a no or no dialog sends it back to coming in as a viewer. A host started in a terminal asks too where the system has a dialog; where it has none, it refuses, and `plural remote pair` stays.

Left for later:

- The desktop app and the terminal on another computer as devices (`kind: computer`). A desktop app that joins through the hub offers no key.
- Devices paired from the computer have no account, so a hub pass is compared with theirs only for devices paired from the room.
- A mark for each connected device in the host's row.

1. **Protocol and host:**
   - `session.hello.device`, the `device` claim on capability tokens.
   - The store gains `expires_at`, `last_seen`, `account` and `kind`.
   - Hosts accept device proofs. Without a paired device nothing changes.
2. **Daemon:** pairing from the room (the system dialog), the device list with expiry, and telling hosts about revocation.
3. **Clients:** the web and mobile web send a device proof when they hold a paired key. The desktop and the terminal use their host key.
4. **App:** "Devices with host rights", the waiting screen on the device ("Confirm on your computer"), device marks in the host's row, and danger mode hidden on devices.

No accounts or relay release is needed. An older host ignores the unknown field, so its client sees what it sees today: a viewer seat.

Tests that must exist before step 3 ships:

- A device proof made for one connection is refused on another.
- A device proof on a plain connection is refused.
- A pass that names another account is refused.
- A revoked device is closed within a second while it is connected, and its token is refused.
- An expired web device is asked to pair again.
- A device cannot turn danger mode on.
- A broken hub that hands out a pass for the host's account gets a viewer or a waiting device, never `p_host`.
- Vectors for the signed message, shared by Python and TypeScript.

## Consequences

- The host has one seat on all of their devices, and the rest of the room sees one person.
- A stolen account still reaches no host. The hub and the accounts service stay out of the host's trust.
- Every device join reads a file under a lock. It is small, and it happens only for devices.
- A paired device now has host rights in rooms and control of the computer as one grant. People who paired a phone for remote control only get both. The release notes say so, and the list makes it visible.
- Clearing a browser's data, or using a new browser, means pairing again. People will meet that dialog more often than the one for remote control.
