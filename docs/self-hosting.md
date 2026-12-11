# Sharing a session

A room is only useful if the people you invite can reach your host. There are three ways, and you choose one in the client: `F2` → Session → *Who can join*. The choice is saved and applies the next time you start `plural`. A fourth, a tunnel, is one command.

| Way | Who can join | What you need |
|---|---|---|
| **This machine** | only you | nothing |
| **Same network** | people on your Wi-Fi, office network or VPN | nothing. The invite link carries your network address, and the host listens on every interface |
| **Over the internet** (default) | anyone you let in | nothing: the Plural relay, or the address of your own |

With *Over the internet* the host connects out to the relay and so does every guest. Nobody opens a port, which is what makes it work from a home network. The relay only routes frames, it never decides permissions and never stores content. The invite link carries the relay address, so a guest needs no setup.

## Through a tunnel

A tunnel gives your host a public address without a server of your own. One command starts the tunnel, waits for its address and starts the host with it:

```bash
plural --tunnel cloudflared
plural --tunnel ngrok
```

The first lines of the conversation show an invite whose link carries the tunnel address (`wss://…`), so a guest joins with `plural join` or from the browser. When you quit, the tunnel stops with the host.

| | needs | the address |
|---|---|---|
| `cloudflared` | the [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) program, no account | new at every start, so old links stop working |
| `ngrok` | the [`ngrok`](https://ngrok.com/download) program and a free account, `ngrok config add-authtoken <token>` once | random on a free plan |

Plural does not install these programs. If one is missing, the command says how to get it.

Two things to know. The tunnel provider terminates TLS, so it can read the traffic: trust it like you would a relay. And your host port is reachable from the internet while the tunnel is up. Only someone who holds the room link, an invite or a token can even ask to come in, and with the default setting nobody sees anything of the room until you let them in. Still, share the link only with the people you mean, and end it with `/invite revoke` if it leaks.

A tunnel suits one person showing a session to a few teammates. For a team that needs a stable link, run a [relay](#the-relay).

## Which way fits

| You want | Run |
|---|---|
| to try it alone | `plural` |
| to show a session to someone on your network | `F2` → Session → Same network, then `plural` |
| to show a session to someone anywhere, now | `plural --tunnel cloudflared` |
| a link that stays the same for your team | a [relay](#the-relay) on Railway, Render or your own server, then `plural --relay wss://…` |
| an agent that keeps running when your laptop is closed | [the host in the cloud](#the-host-in-the-cloud) |
| a host on a home server or a Mac mini | [self-hosting on your own machine](#self-hosting-on-your-own-machine) |

The same choices exist as options for scripts and servers: `--relay <url>` for the internet, `--bind 0.0.0.0 --public-url ws://<your address>:<port>` for the network. Every option can also be an environment variable (`PLURAL_RELAY_URL`, `PLURAL_BIND_HOST`, `PLURAL_PUBLIC_URL`, `PLURAL_PORT`), and a flag wins over a variable. An address given as a flag also wins over the saved choice in the client.

If the relay restarts or the network drops, nothing needs to be done. The host reconnects on its own within a few seconds and takes its room back. Guests see *connection lost, reconnecting…*, keep their seat and carry on. If a tunnel stops, the host shows a warning in the conversation, because the links through it no longer work.

Use a relay you run yourself or one you trust: it sees who connects and when, and the size of every message. Guests use the room link and wait for you to let them in, see [Usage](usage.md#let-people-in).

# Running Plural on a server

A room has two parts that can live anywhere:

- the **relay** routes frames between the host and the people in the room. It never decides permissions and never stores content. Run one per team, or share one.
- the **host** runs the agent with your key and keeps the log. On a server it connects out to the relay, so it needs no public address and no open port.

People join with an invite from the terminal (`plural join "wss://…"`) or from the web client. A web client served over https can only reach a relay over `wss://`, which is why the relay sits behind TLS.

## The relay

### Limits and clean-up

A relay that anyone can reach needs limits, so it has them:

- A room is forgotten 15 minutes after its host left and no one is in it. The host can come back within that time and the room is still its own. After it the room id is free, unless the host had an account (below).
- One address can host 5 rooms without an account, and bring 30 guests at once, and can open at most 20 connections in a burst and 2 per second after that. A host with an account is counted by its account instead: 20 rooms, from any address, so a team behind one office address is not held to five. A host or a guest over a limit is refused with the close code 4429, and a host is told which limit it was.
- A room holds 10 guests on the relay. The relay holds at most 1000 rooms at once. Rooms that are off the relay count towards none of this.

Behind a proxy every client looks like the proxy. Tell the relay how many proxies are in front of it with `PLURAL_RELAY_PROXY_HOPS` (the images set it to 1, which is right for Caddy, Railway and Render) and it takes the client address from the `X-Forwarded-For` header. Use 0 when the relay is reached directly. If the relay log shows the same `peer=` for different people, raise the number of hops, or raise the limits with `PLURAL_RELAY_MAX_ROOMS`, `PLURAL_RELAY_ROOMS_PER_PEER`, `PLURAL_RELAY_ROOMS_PER_ACCOUNT` and `PLURAL_RELAY_GUESTS_PER_PEER`.

### Only Plural clients

A public relay sees scanners and stray scripts. `plural-host relay --clients-only` (or `PLURAL_RELAY_CLIENTS_ONLY=1`) refuses any request that does not call itself a Plural client, with a 403. Every Plural client says `User-Agent: plural/<version>` (`plural-client` for the TypeScript client). A browser cannot set that header, so list the address of your web client with `--web-origin https://web.example.com` (`PLURAL_RELAY_WEB_ORIGINS`, comma separated). `/healthz` stays open for health checks.

This is a filter, not authentication: anyone can send the header, so the limits above still apply.

### Hosts with an account

`plural-host relay --accounts-url https://accounts.example.com` (or `PLURAL_RELAY_ACCOUNTS_URL`) makes the relay read the certificate a host sends when it opens a room, check it against the accounts service's public key, and log one line, `relay.entitlement`, with the outcome: `valid`, `none` (no certificate), `expired`, `forged`, `malformed`, `other_key` (a genuine certificate for another host key) or `unverified` (the key had not arrived yet). `/metrics` adds the counts since the relay started. The relay refuses no one for any of these and never calls the service while a host is opening a room: it reads the key in the background and again every hour. Without the option nothing changes. See ADR 0013.

`--require-account` (`PLURAL_RELAY_REQUIRE_ACCOUNT=1`, only together with `--accounts-url`) turns the log into a rule: a host that opens a room without a valid certificate is closed with 4402 (no certificate), 4403 (expired, forged, malformed or for another computer) or 4503 (the accounts key has not arrived yet, so try again), each with a reason that tells the person to run `plural login`. Guests are never asked for anything, and `/healthz` says `{"ok": true, "accounts": "required"}` so a client can ask before it opens a room. Nothing else changes: a relay without the option, which is every self-hosted one by default, still lets everyone host. See ADR 0017.

### Rooms stay with their host

With `--accounts-url`, a room opened by a host with a valid certificate belongs to that host's key and account. While the host is away, another key is closed with 4409, past the 15 minutes and whatever the other key's account. While nobody hosts the room, the owner can come back with a new key from the same account (after a reinstall, say), and a handover moves the room as before. A room whose host has no account is held only for the 15 minutes.

The relay keeps this in memory. To keep it across restarts and deploys, give it a file:

```bash
plural-host relay --room-keys /data/rooms.db      # or PLURAL_RELAY_ROOM_KEYS=/data/rooms.db
```

It holds, for each room, its id, the host's public key, the account and when the host was last seen, and nothing about what was said. A room whose host has not been back for 30 days is forgotten. plural creates the file readable by its owner only. Without it, a restart frees every room, and the first key to come back for a room takes it.

### A journal of who connected

A relay keeps no record of its rooms unless you ask for one. Give it a file and it writes a line each time a host connects or leaves and each time a guest joins or leaves:

```bash
plural-host relay --journal /data/journal.db      # or PLURAL_RELAY_JOURNAL=/data/journal.db
```

A line holds the time, what happened, and the room, the host key, the address and the account as keyed hashes. The key is random and stays in the file, so the same host is the same value next week, and the file names no address, key, room or account. It never holds a frame, a prompt or a file. Someone who has the file can still test a guess against it, an address for example, so keep it as private as the team directory (plural creates it readable by its owner only), and tell the people who use your relay that you keep it.

`plural-host relay-report --journal /data/journal.db` reads it: how many hosts there were, how many came back on another day, how many had a guest from another address and on how many days, and for the hosts first seen in each week, how many were active in each of the four weeks after. `--exclude <host>` leaves a host out, your own for example, and `--json` prints the same as JSON.

A guest from an address the host itself has used is counted apart: it is most likely the host's own browser or second computer. Two people behind one office address look the same to the relay, so the count of guests from another address is a lower bound.

### Remote control

A relay started with `--accounts-url` also joins a person's browser to their own computers (ADR 0020), at `/computer/{machine}`. It carries sealed messages it cannot read, and `/metrics` counts the computers connected. Without the option it offers none of this. A web client offers it only when built with `VITE_REMOTE=true`.

### Railway

Create a service from this repository and set the variable `RAILWAY_DOCKERFILE_PATH=deploy/relay.Dockerfile`, or point the service's config file at [`deploy/railway/relay.json`](../deploy/railway/relay.json). Generate a domain for it. Railway terminates TLS, so the relay is at `wss://<name>.up.railway.app`. The relay listens on the `PORT` Railway gives it and answers `/healthz`. Set `PLURAL_RELAY_BIND` to change the address it binds, the images set it to `0.0.0.0`.

### Your own server

On a machine with Docker and a domain pointing to it:

```bash
cd deploy
RELAY_DOMAIN=relay.example.com docker compose up -d
```

Caddy gets a certificate from Let's Encrypt and renews it, and the relay is at `wss://relay.example.com`.

### Render

[`render.yaml`](../render.yaml) is a blueprint with the relay as a web service and a host as a worker with a disk.

## The host in the cloud

The image [`deploy/host.Dockerfile`](../deploy/host.Dockerfile) runs a host as a service. Give it a volume at `/data`, which keeps the log, the room, the host key and the workspace across restarts, and these variables:

| variable | |
|---|---|
| `PLURAL_RELAY_URL` | required, for example `wss://relay.example.com` |
| `ANTHROPIC_API_KEY` | or another provider, see [configuration](configuration.md) |
| `GIT_URL` | the repository the agent works on, cloned into the workspace the first time. A token in the URL is removed from the clone's remote |
| `GIT_BRANCH` | optional |
| `PLURAL_ROOM` | optional, a fixed room id. Without it the host picks one and keeps it in `/data/room` |
| `PLURAL_HOST_NAME` | optional, the name the room sees |

When it starts, the host prints the room, the room link and the host link to its log. Start it with `PLURAL_ADMISSION=open` if nobody is there to let people in, and keep the link private then. Open the host link in the web client or with `plural join` to approve actions and create more invites. Anyone who can read the log can become the host, so keep the logs private.

- **Railway:** a service with `RAILWAY_DOCKERFILE_PATH=deploy/host.Dockerfile` (or [`deploy/railway/host.json`](../deploy/railway/host.json)) and a volume at `/data`.
- **Render:** the `plural-host` worker in [`render.yaml`](../render.yaml).
- **Any VM:** [`deploy/cloud-init.yaml`](../deploy/cloud-init.yaml) installs Docker, builds the image and runs it. Fill in the three values at the top.

The image runs as an unprivileged user and has git, ssh, curl and ripgrep. A project that needs another toolchain, such as Node or Go, builds its own image `FROM` this one.

## Self-hosting on your own machine

A Mac mini, a home server or any box you can shell into. Install Plural with `install.sh`, then keep the host running as a service with a fixed room:

```bash
mkdir -p ~/.config/plural
cat > ~/.config/plural/host.env <<'ENV'
PLURAL_RELAY_URL=wss://relay.example.com
PLURAL_ROOM=r_team
PLURAL_WORKSPACE=/home/you/project
ANTHROPIC_API_KEY=sk-ant-...
ENV
chmod 600 ~/.config/plural/host.env
```

- **Linux:** copy [`deploy/systemd/plural-host.service`](../deploy/systemd/plural-host.service) to `~/.config/systemd/user/`, then `systemctl --user enable --now plural-host`. The links are in `journalctl --user -u plural-host`.
- **macOS:** copy [`deploy/launchd/dev.plural.host.plist`](../deploy/launchd/dev.plural.host.plist) to `~/Library/LaunchAgents/`, then `launchctl load ~/Library/LaunchAgents/dev.plural.host.plist`. The links are in `~/Library/Logs/plural-host.log`, readable only by you.

The room id stays the same across restarts, so the log and the session continue where they were.
