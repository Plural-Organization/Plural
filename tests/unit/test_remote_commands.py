"""What a paired device is told about a room (ADR 0020, ADR 0039)."""

from plural.daemon.remote.commands import (
    _for_device,  # pyright: ignore[reportPrivateUsage]
)


def test_a_device_gets_the_room_without_the_hosts_token() -> None:
    room: dict[str, object] = {
        "room": "r_x",
        "host_link": "wss://relay.example/r_x?token=secret.sig&key=hostkey",
        "local_link": "ws://127.0.0.1:7777/r_x?token=secret.sig",
    }
    shown = _for_device(room)
    assert shown == {"room": "r_x", "host_link": "wss://relay.example/r_x?key=hostkey"}
