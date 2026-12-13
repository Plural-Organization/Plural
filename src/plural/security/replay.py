from datetime import datetime, timedelta


class ReplayGuard:
    def __init__(self, window: timedelta) -> None:
        self._window = window
        # When each key may be forgotten.
        self._seen: dict[str, datetime] = {}

    def fresh(self, key: str, now: datetime, *, until: datetime | None = None) -> bool:
        """True the first time `key` is seen. It is remembered for the window, or until `until`
        when later: the expiry of what it vouches for, which a replay could still use."""
        for stale in [key for key, forget_at in self._seen.items() if forget_at < now]:
            del self._seen[stale]
        if key in self._seen:
            return False
        forget_at = now + self._window
        self._seen[key] = forget_at if until is None else max(forget_at, until)
        return True
