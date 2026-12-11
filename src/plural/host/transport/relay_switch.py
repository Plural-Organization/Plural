import asyncio
from collections.abc import Callable
from contextlib import suppress

from plural.host.inbox import Inbox
from plural.host.transport.relay_link import RelayLink


class RelaySwitch:
    """The way into a room from other computers, turned on and off while the room runs."""

    def __init__(self, make: Callable[[str], RelayLink], url: str | None = None) -> None:
        self._make = make
        self.link = make(url) if url else None
        self._changed = asyncio.Event()
        # Set while no link is being served, so turning off returns once its guests are let go.
        self._idle = asyncio.Event()
        self._idle.set()

    def turn_on(self, url: str) -> RelayLink:
        self.link = self._make(url)
        self._changed.set()
        return self.link

    async def turn_off(self) -> None:
        self.link = None
        self._changed.set()
        await self._idle.wait()

    async def serve(self, inbox: Inbox) -> None:
        while True:
            self._changed.clear()
            if self.link is None:
                await self._changed.wait()
                continue
            self._idle.clear()
            serving = asyncio.create_task(self.link.serve(inbox), name="relay")
            changed = asyncio.create_task(self._changed.wait())
            try:
                await asyncio.wait({serving, changed}, return_when=asyncio.FIRST_COMPLETED)
                if serving.done():
                    # It failed, which ends the host, or another host took the room over.
                    serving.result()
                    await changed
            finally:
                changed.cancel()
                serving.cancel()
                with suppress(asyncio.CancelledError):
                    await serving
                self._idle.set()
