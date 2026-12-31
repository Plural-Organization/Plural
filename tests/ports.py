import os
import socket
from itertools import count

# Below the ports the system hands out by itself (from 32768 on Linux, 49152 on macOS), so no
# connection or server of another test takes one between the choice and its use. Each process of a
# parallel run has a range of its own.
_FIRST = 20000
_PER_WORKER = 1000
_WORKERS = 12

_taken = count()


def free_port() -> int:
    worker = int(os.environ.get("PYTEST_XDIST_WORKER", "gw0").removeprefix("gw")) % _WORKERS
    for _ in range(_PER_WORKER):
        port = _FIRST + worker * _PER_WORKER + next(_taken) % _PER_WORKER
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise RuntimeError("no free port for this test")
