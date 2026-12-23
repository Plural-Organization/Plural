import ipaddress
import time
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class RelayLimits:
    max_message_bytes: int = 4 * 1024 * 1024
    # Connections, not people: a host lets in 20 people, some with two windows, and others knock.
    max_guests_per_room: int = 40
    max_rooms: int = 1000
    guest_queue: int = 512
    host_queue: int = 4096
    # What the relay holds for one socket that is slow to read, before it gives up on it.
    guest_queue_bytes: int = 8 * 1024 * 1024
    host_queue_bytes: int = 32 * 1024 * 1024
    messages_per_second: float = 20.0
    burst: int = 40
    # A host sends a frame per guest per event, and replays its queue when it reconnects, so it
    # is held to bytes, not messages.
    host_bytes_per_second: float = 16 * 1024 * 1024
    host_burst_bytes: int = 64 * 1024 * 1024
    room_ttl_s: float = 900.0
    # Hosts without an account are counted by address; signed-in hosts by account, so a team
    # behind one office address is not held to five rooms.
    max_rooms_per_peer: int = 5
    max_rooms_per_account: int = 20
    max_guests_per_peer: int = 30
    connects_per_second: float = 2.0
    connect_burst: int = 20
    # A dev server's first page asks for a hundred files or more at once.
    preview_requests_per_second: float = 50.0
    preview_burst: int = 300
    max_preview_requests: int = 64
    max_preview_body_bytes: int = 1_000_000
    preview_timeout_s: float = 30.0
    # How long a host or computer has to say who it is, and how many may be saying it at once
    # from one address.
    opening_timeout_s: float = 10.0
    max_openings_per_peer: int = 20


def peer_of(forwarded: str | None, client: str | None, proxy_hops: int) -> str:
    if proxy_hops > 0 and forwarded:
        hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
        if len(hops) >= proxy_hops:
            return _network(hops[-proxy_hops])
    return _network(client or "unknown")


def _network(address: str) -> str:
    """One IPv6 subscriber holds a whole /64, so the limits count the /64."""
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return address
    if isinstance(parsed, ipaddress.IPv6Address):
        if parsed.ipv4_mapped is not None:
            return str(parsed.ipv4_mapped)
        return str(ipaddress.IPv6Network((parsed, 64), strict=False))
    return address


class TokenBucket:
    def __init__(
        self, rate: float, burst: int, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._rate = rate
        self._burst = burst
        self._clock = clock
        self._tokens = float(burst)
        self._updated = clock()

    def full(self) -> bool:
        refilled = self._tokens + (self._clock() - self._updated) * self._rate
        return refilled >= self._burst

    def take(self, amount: float = 1) -> bool:
        now = self._clock()
        self._tokens = min(self._burst, self._tokens + (now - self._updated) * self._rate)
        self._updated = now
        if self._tokens < amount:
            return False
        self._tokens -= amount
        return True


@dataclass(slots=True)
class _Peer:
    # Apart, so that guests knocking at rooms that are away do not keep the network's hosts out.
    host_bucket: TokenBucket
    guest_bucket: TokenBucket
    hosts: int = 0
    guests: int = 0
    openings: int = 0

    def idle(self) -> bool:
        counted = self.hosts or self.guests or self.openings
        return not counted and self.host_bucket.full() and self.guest_bucket.full()


class PeerGate:
    def __init__(self, limits: RelayLimits, clock: Callable[[], float] = time.monotonic) -> None:
        self._limits = limits
        self._clock = clock
        self._peers: dict[str, _Peer] = {}

    def admit(self, peer: str, *, host: bool) -> bool:
        return self.take(peer, host=host) and self.hold(peer, host=host)

    def take(self, peer: str, *, host: bool) -> bool:
        """Spends one of the address's connections per second, as a host or as a guest."""
        entry = self._entry(peer)
        return (entry.host_bucket if host else entry.guest_bucket).take()

    def hold(self, peer: str, *, host: bool) -> bool:
        """Counts one more host or guest for the address, within its limit."""
        entry = self._entry(peer)
        if host:
            if entry.hosts >= self._limits.max_rooms_per_peer:
                return False
            entry.hosts += 1
        else:
            if entry.guests >= self._limits.max_guests_per_peer:
                return False
            entry.guests += 1
        return True

    def _entry(self, peer: str) -> _Peer:
        if len(self._peers) >= _PRUNE_ABOVE:
            self._peers = {key: value for key, value in self._peers.items() if not value.idle()}
        entry = self._peers.get(peer)
        if entry is None:
            rate, burst = self._limits.connects_per_second, self._limits.connect_burst
            entry = self._peers[peer] = _Peer(
                TokenBucket(rate, burst, self._clock), TokenBucket(rate, burst, self._clock)
            )
        return entry

    def begin_opening(self, peer: str) -> bool:
        """Counts a host that has connected but not yet said who it is, within the limit."""
        entry = self._entry(peer)
        if entry.openings >= self._limits.max_openings_per_peer:
            return False
        entry.openings += 1
        return True

    def end_opening(self, peer: str) -> None:
        entry = self._peers.get(peer)
        if entry is not None:
            entry.openings = max(0, entry.openings - 1)

    def release(self, peer: str, *, host: bool) -> None:
        entry = self._peers.get(peer)
        if entry is None:
            return
        if host:
            entry.hosts = max(0, entry.hosts - 1)
        else:
            entry.guests = max(0, entry.guests - 1)


_PRUNE_ABOVE = 1024


class Throttle:
    def __init__(
        self, rate: float, burst: int, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._rate = rate
        self._burst = burst
        self._clock = clock
        self._buckets: dict[str, TokenBucket] = {}

    def allow(self, peer: str) -> bool:
        if len(self._buckets) >= _PRUNE_ABOVE:
            self._buckets = {key: value for key, value in self._buckets.items() if not value.full()}
        bucket = self._buckets.get(peer)
        if bucket is None:
            bucket = self._buckets[peer] = TokenBucket(self._rate, self._burst, self._clock)
        return bucket.take()
