# Replacing the relay

`swap.sh` replaces the relay of `relay.plrl.host` without a moment when nobody answers. A small TCP
door (nginx) listens on 127.0.0.1:8787, where the tunnel comes in, and leads to one of two places:
blue on 8791 or green on 8792.

1. The new relay starts in the free place, on the same `plural-relay-data` volume.
2. Once it is ready, which includes having the accounts key, the door leads new connections to it.
3. The old relay stops. Hosts, guests and computers come back to the new one by themselves.

Connections cannot be moved between processes, so everybody reconnects once, which takes about a
second. The old relay is not drained slowly: a guest who came back to the new relay before the host
did would find no room there.

## On the server

Build the image from the release tag, as `plural-relay:<version>-<commit>`, then:

    deploy/relay/swap.sh plural-relay:<version>-<commit>

The first time, the door has to take port 8787 from the running relay, so nobody answers for a
moment, once:

    docker pull nginx:1.29-alpine
    deploy/relay/swap.sh --first plural-relay:<version>-<commit>

If the new relay does not become ready, the old one was never touched. The one that was replaced is
kept, stopped, until the next swap. `rooms.db` is copied to `~/plural-relay-front/backups` first.

Do not swap the relay while the accounts service is being deployed.
