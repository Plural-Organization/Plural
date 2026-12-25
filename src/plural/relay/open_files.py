"""How many sockets the relay's process may hold."""

import sys
from typing import Final

import structlog

log = structlog.get_logger(__name__)

# A thousand rooms with forty guests each, and some to spare.
WANTED: Final = 65_536


def allow_many_sockets(wanted: int = WANTED) -> None:
    """Raises this process's soft limit on open files towards the hard one. Docker starts a process
    with 1024, and every host, guest and computer is an open file: the next one is not answered."""
    if sys.platform == "win32":
        return
    import resource

    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    most = wanted if hard == resource.RLIM_INFINITY else min(wanted, hard)
    if soft == resource.RLIM_INFINITY or soft >= most:
        return
    try:
        resource.setrlimit(resource.RLIMIT_NOFILE, (most, hard))
    except (OSError, ValueError):
        log.warning("relay.open_files_limited", limit=soft)
