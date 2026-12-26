#!/usr/bin/env bash
# Replaces the running relay with another image, without a moment when nobody answers.
#
# Two places, blue (8791) and green (8792), stand behind a small TCP door on 8787, where the tunnel
# comes in. The new relay starts in the free place, and only once it is ready does the door send new
# connections there. The old relay is stopped right after that: a room lives in one process, so its
# host and its guests have to move together. They come back by themselves in about a second.
#
#   swap.sh <image>          replace the relay behind the door
#   swap.sh --first <image>  the one time the door itself is put in place of `plural-relay`
set -euo pipefail

FIRST=false
if [ "${1:-}" = --first ]; then FIRST=true; shift; fi
if [ "$#" -ne 1 ]; then echo "usage: $0 [--first] <image>" >&2; exit 64; fi
IMAGE=$1
HERE=$(cd "$(dirname "$0")" && pwd -P)
DIR="${PLURAL_RELAY_DIR:-$HOME/plural-relay-front}"
DOOR=plural-relay-front
DOOR_IMAGE="${PLURAL_RELAY_DOOR_IMAGE:-nginx:1.29-alpine}"
DOOR_CONF=/etc/nginx/conf/nginx.conf
VOLUME=plural-relay-data

port_of() { if [ "$1" = blue ]; then echo 8791; else echo 8792; fi; }
exists() { docker container inspect "$1" >/dev/null 2>&1; }
running() { [ "$(docker inspect --format '{{.State.Running}}' "$1" 2>/dev/null)" = true ]; }
healthy() {
  for _ in $(seq 60); do
    curl -fsS -m 2 "http://127.0.0.1:$1/healthz" >/dev/null 2>&1 && return 0
    sleep 0.25
  done
  return 1
}
setting() {
  docker inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n "s/^$2=//p"
}
point_at() {
  sed "s/@PORT@/$(port_of "$1")/" "$HERE/front.conf" >"$DIR/conf/nginx.conf.new"
  mv "$DIR/conf/nginx.conf.new" "$DIR/conf/nginx.conf"
}
# Told the file each time: without it nginx looks at the image's own settings, not at the door's.
door() { docker exec "$DOOR" nginx -c "$DOOR_CONF" "$@"; }
send_to() {
  point_at "$1"
  door -t -q && door -s reload || return 1
  # The door takes the new settings a moment after it was told to; until then it asks the old relay.
  sleep 1
}

docker image inspect "$IMAGE" >/dev/null
if $FIRST; then
  if exists "$DOOR"; then echo "$DOOR is there already: run without --first" >&2; exit 1; fi
  docker image inspect "$DOOR_IMAGE" >/dev/null
  OLD=plural-relay NEXT=blue
else
  if ! running "$DOOR"; then echo "$DOOR does not run: start it, or run with --first" >&2; exit 1; fi
  if grep -q "proxy_pass 127.0.0.1:$(port_of blue);" "$DIR/conf/nginx.conf"; then
    OLD=plural-relay-blue NEXT=green
  else
    OLD=plural-relay-green NEXT=blue
  fi
fi
NEW=plural-relay-$NEXT
if ! running "$OLD"; then echo "$OLD does not run" >&2; exit 1; fi

ORIGINS=$(setting "$OLD" PLURAL_RELAY_WEB_ORIGINS)
ACCOUNTS=$(setting "$OLD" PLURAL_RELAY_ACCOUNTS_URL)
CLIENTS=$(setting "$OLD" PLURAL_RELAY_CLIENTS_ONLY)
if [ -z "$ORIGINS" ] || [ -z "$ACCOUNTS" ] || [ -z "$CLIENTS" ]; then
  echo "the settings of $OLD could not be read" >&2; exit 1
fi

umask 022
mkdir -p "$DIR/conf"
(
  # Read through SQLite, so that a write halfway through does not end up in the copy.
  umask 077
  mkdir -p "$DIR/backups"
  docker exec "$OLD" python -c '
import sqlite3, sys
copy = sqlite3.connect(":memory:")
sqlite3.connect("file:/data/rooms.db?mode=ro", uri=True).backup(copy)
sys.stdout.buffer.write(copy.serialize())
' >"$DIR/backups/rooms-$(date -u +%Y%m%dT%H%M%SZ).db"
)

# What stood in the free place is the relay before the last one.
if exists "$NEW"; then
  if running "$NEW"; then echo "$NEW runs, and the door does not lead to it" >&2; exit 1; fi
  docker rm "$NEW" >/dev/null
fi
docker run -d --name "$NEW" --restart unless-stopped \
  --mount "type=volume,src=$VOLUME,dst=/data" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory 1g --memory-swap 1g --pids-limit 256 --ulimit nofile=65536:65536 \
  --log-opt max-size=20m --log-opt max-file=5 \
  -e PLURAL_RELAY_WEB_ORIGINS="$ORIGINS" \
  -e PLURAL_RELAY_ACCOUNTS_URL="$ACCOUNTS" \
  -e PLURAL_RELAY_CLIENTS_ONLY="$CLIENTS" \
  --publish "127.0.0.1:$(port_of "$NEXT"):8787" "$IMAGE" >/dev/null
if ! healthy "$(port_of "$NEXT")"; then
  echo "$NEW is not ready; $OLD still serves" >&2
  docker logs --tail 30 "$NEW" >&2 || true
  docker stop "$NEW" >/dev/null
  exit 1
fi

if $FIRST; then
  point_at "$NEXT"
  docker create --name "$DOOR" --restart unless-stopped --network host --user 101:101 \
    --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --pids-limit 64 --ulimit nofile=131072:131072 \
    --log-opt max-size=20m --log-opt max-file=5 \
    --mount "type=bind,src=$DIR/conf,dst=/etc/nginx/conf,readonly" \
    "$DOOR_IMAGE" nginx -c "$DOOR_CONF" -g 'daemon off;' >/dev/null
  # The door needs the port the old relay listens on: this once, nobody answers for a moment.
  docker stop -t 20 "$OLD" >/dev/null
  docker start "$DOOR" >/dev/null || true
  if healthy 8787; then echo "the door is in place, $NEW serves"; exit 0; fi
  echo "the door does not answer, putting $OLD back" >&2
  docker logs --tail 30 "$DOOR" >&2 || true
  docker stop "$DOOR" "$NEW" >/dev/null || true
  docker rm "$DOOR" >/dev/null || true
  docker start "$OLD" >/dev/null
  healthy 8787 && echo "$OLD serves again" >&2
  exit 1
fi

if ! send_to "$NEXT"; then
  echo "the door did not take its new settings; $OLD still serves" >&2
  if [ "$OLD" = plural-relay-blue ]; then point_at blue; else point_at green; fi
  docker stop "$NEW" >/dev/null
  exit 1
fi
docker stop -t 20 "$OLD" >/dev/null
if healthy 8787; then echo "$NEW serves; $OLD is stopped and kept"; exit 0; fi
echo "nothing answers behind the door, going back to $OLD" >&2
docker start "$OLD" >/dev/null
if [ "$OLD" = plural-relay-blue ]; then healthy 8791 && send_to blue; else healthy 8792 && send_to green; fi
docker stop "$NEW" >/dev/null
exit 1
