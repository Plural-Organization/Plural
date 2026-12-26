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
  for _ in $(seq "${2:-60}"); do
    curl -fsS -m 2 "http://127.0.0.1:$1/healthz" >/dev/null 2>&1 && return 0
    sleep 0.25
  done
  return 1
}
settings() { docker inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}'; }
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
# Once the switch begins, a lost terminal must not end it halfway, with two relays or with none.
see_through() { trap - EXIT; trap '' HUP INT TERM PIPE; }

umask 022
mkdir -p "$DIR/conf"
exec 9>"$DIR/lock"
if ! flock -n 9; then echo "another swap is under way" >&2; exit 1; fi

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
if ! exists "$OLD"; then echo "there is no $OLD to take the settings from" >&2; exit 1; fi

# Every setting the relay was given goes on to the next one, whatever it is: one left behind, such as
# the requirement to have an account, would be gone without a word. What its image sets stays there.
GIVEN=$(settings "$OLD")
OF_IMAGE=$(settings "$(docker inspect --format '{{.Image}}' "$OLD")")
ENVS=()
while IFS= read -r line; do
  if [ -n "$line" ] && ! grep -qxF -- "$line" <<<"$OF_IMAGE"; then ENVS+=(-e "$line"); fi
done <<<"$GIVEN"
for name in WEB_ORIGINS ACCOUNTS_URL CLIENTS_ONLY; do
  if ! grep -q "^PLURAL_RELAY_$name=." <<<"$GIVEN"; then
    echo "$OLD has no PLURAL_RELAY_$name" >&2; exit 1
  fi
done

# Read through SQLite, so that a write halfway through does not end up in the copy. A relay that is
# broken cannot make one, and that must not be in the way of putting a good one in its place.
COPY="$DIR/backups/rooms-$(date -u +%Y%m%dT%H%M%SZ).db"
(umask 077 && mkdir -p "$DIR/backups" && : >"$COPY")
if ! docker exec "$OLD" python -c '
import sqlite3, sys
copy = sqlite3.connect(":memory:")
sqlite3.connect("file:/data/rooms.db?mode=ro", uri=True).backup(copy)
sys.stdout.buffer.write(copy.serialize())
' >"$COPY"; then
  echo "no copy of rooms.db: $OLD does not answer" >&2
  rm -f "$COPY"
fi

# What stood in the free place is the relay before the last one.
if exists "$NEW"; then
  if running "$NEW"; then
    echo "$NEW runs, but the door leads to $OLD: a swap was cut off. Stop $NEW and try again" >&2
    exit 1
  fi
  docker rm "$NEW" >/dev/null
fi
# Until the door is told, whatever ends this script leaves the old relay alone and takes the new one
# away: two that run side by side would split the hosts from their guests later.
trap 'docker stop "$NEW" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$NEW" --restart unless-stopped \
  --mount "type=volume,src=$VOLUME,dst=/data" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory 1g --memory-swap 1g --pids-limit 256 --ulimit nofile=65536:65536 \
  --log-opt max-size=20m --log-opt max-file=5 \
  "${ENVS[@]}" \
  --publish "127.0.0.1:$(port_of "$NEXT"):8787" "$IMAGE" >/dev/null
# Asked again a little later: one that falls over right after its start must not get the connections.
if ! { healthy "$(port_of "$NEXT")" && sleep 3 && healthy "$(port_of "$NEXT")" 1; }; then
  echo "$NEW is not ready; $OLD still serves" >&2
  docker logs --tail 30 "$NEW" >&2 || true
  exit 1
fi
# The relay starts without the accounts service too, but then it takes no computer in and cannot tell
# whose a host is. The old one still knows the key: better to wait with it.
if ! docker exec "$NEW" python -c '
import os
from plural.security.entitlement import fetch_verifier
fetch_verifier(os.environ["PLURAL_RELAY_ACCOUNTS_URL"])
' 2>/dev/null; then
  echo "the accounts service does not answer $NEW; $OLD still serves, try again later" >&2
  exit 1
fi

if $FIRST; then
  point_at "$NEXT"
  DOOR_OPTIONS=(--user 101:101 --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m
    --cap-drop ALL --security-opt no-new-privileges
    --memory 512m --pids-limit 64 --ulimit nofile=131072:131072
    --mount "type=bind,src=$DIR/conf,dst=/etc/nginx/conf,readonly")
  # Tried away from the network before the old relay stops: a door that cannot open costs nothing.
  if ! docker run --rm --network none "${DOOR_OPTIONS[@]}" --entrypoint nginx \
    "$DOOR_IMAGE" -c "$DOOR_CONF" -t -q >&2; then
    echo "the door cannot start; $OLD still serves" >&2
    exit 1
  fi
  docker create --name "$DOOR" --restart unless-stopped --network host "${DOOR_OPTIONS[@]}" \
    --log-opt max-size=20m --log-opt max-file=5 \
    "$DOOR_IMAGE" nginx -c "$DOOR_CONF" -g 'daemon off;' >/dev/null
  # The door needs the port the old relay listens on: this once, nobody answers for a moment.
  see_through
  docker stop -t 20 "$OLD" >/dev/null
  docker start "$DOOR" >/dev/null || true
  if healthy 8787 20; then echo "the door is in place, $NEW serves"; exit 0; fi
  echo "the door does not answer, putting $OLD back" >&2
  docker logs --tail 30 "$DOOR" >&2 || true
  docker stop "$DOOR" "$NEW" >/dev/null || true
  docker rm "$DOOR" >/dev/null || true
  docker start "$OLD" >/dev/null
  healthy 8787 && echo "$OLD serves again" >&2
  exit 1
fi

see_through
if ! send_to "$NEXT"; then
  echo "the door did not take its new settings; $OLD still serves" >&2
  if [ "$OLD" = plural-relay-blue ]; then point_at blue; else point_at green; fi
  docker stop "$NEW" >/dev/null
  exit 1
fi
docker stop -t 20 "$OLD" >/dev/null
# It was ready a moment ago, so one that is silent now is broken: do not wait long to go back.
if healthy 8787 8; then echo "$NEW serves; $OLD is stopped and kept"; exit 0; fi
echo "nothing answers behind the door, going back to $OLD" >&2
docker start "$OLD" >/dev/null
if [ "$OLD" = plural-relay-blue ]; then healthy 8791 && send_to blue; else healthy 8792 && send_to green; fi
docker stop "$NEW" >/dev/null
exit 1
