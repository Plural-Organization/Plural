"""The relay is turned on and off under a running room; its host here never notices."""

import asyncio
from collections.abc import AsyncGenerator
from pathlib import Path
from types import SimpleNamespace

import pytest

from plural.core.errors import Conflict
from plural.host import bootstrap
from plural.host.transport.relay_link import RelayLink
from plural.protocol.commands import AdmissionSet, PromptSubmit
from plural.protocol.events import InviteCreated, RunEnded, SessionWelcome
from plural.protocol.models import HOST_PARTICIPANT_ID, AdmissionMode
from plural.storage.sessions import RELAY
from tests.doubles import FakeProvider, StallingProvider
from tests.e2e.support import RelayServer, Session, running_session
from tests.ports import free_port


@pytest.fixture
async def relay() -> AsyncGenerator[RelayServer]:
    server = RelayServer()
    await server.start()
    try:
        yield server
    finally:
        await server.stop()


async def until_connected(session: Session, participant_id: str, connected: bool) -> None:
    async with asyncio.timeout(15):
        while session.host.actor.state.participants[participant_id].connected is not connected:
            await asyncio.sleep(0.02)


def welcomes(events: list[object]) -> int:
    return sum(isinstance(event, SessionWelcome) for event in events)


async def test_a_guest_comes_and_goes_with_the_relay_while_the_host_stays(
    tmp_path: Path, relay: RelayServer
) -> None:
    async with running_session(
        tmp_path, relayed=False, provider=FakeProvider(), overrides={"disconnect_grace_s": 0.1}
    ) as session:
        host = session.host
        here = host.local_link
        assert host.host_link == here
        owner = await session.watch(here, "Host")
        await owner.client.send(AdmissionSet(mode=AdmissionMode.OPEN))

        await host.go_online(relay.url)
        assert host.host_link.startswith(f"{relay.url}/{host.room}?token=")
        assert host.local_link == here
        guest = await session.watch(host.room_link.link, "Alia")
        me = guest.client.projection.me
        assert me is not None
        await guest.client.send(PromptSubmit(text="hello"))
        await owner.next(RunEnded)

        await host.go_offline()
        assert host.host_link == here
        await until_connected(session, me.id, False)
        assert host.actor.state.participants[HOST_PARTICIPANT_ID].connected
        # Nobody asked for an invite: an app would put the one it is sent on the clipboard.
        assert not any(isinstance(event, InviteCreated) for event in owner.events)
        await owner.client.send(PromptSubmit(text="still here"))
        await owner.next(RunEnded)

        # The same guest, with the token from before.
        await host.go_online(relay.url)
        await until_connected(session, me.id, True)
        assert welcomes(list(owner.events)) == 1


async def test_a_run_goes_on_through_the_switch(tmp_path: Path, relay: RelayServer) -> None:
    provider = StallingProvider(text="working")
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.watch(session.host.local_link, "Host")
        await owner.client.send(PromptSubmit(text="go"))
        async with asyncio.timeout(5):
            while session.host.actor.state.run is None:
                await asyncio.sleep(0.01)
        run = session.host.actor.state.run
        await session.host.go_online(relay.url)
        await session.host.go_offline()
        assert session.host.actor.state.run is run
        assert welcomes(list(owner.events)) == 1


async def test_a_room_that_starts_on_the_relay_has_a_door_here_too(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider()) as session:
        assert session.host.local_link.startswith("ws://127.0.0.1:")
        assert session.host.local_link != session.host.host_link
        # Kept as open, so it is on the relay again when it is continued.
        assert await session.host.store.meta(RELAY) == "on"
        here = await session.watch(session.host.local_link, "Host")
        afar = await session.owner()
        assert session.relay is not None
        await session.relay.stop()
        await here.client.send(PromptSubmit(text="the relay is gone"))
        await here.next(RunEnded)
        assert afar.client.projection.me is not None


async def test_a_relay_that_does_not_answer_leaves_the_room_as_it_was(
    tmp_path: Path, relay: RelayServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bootstrap, "RELAY_ANSWER_S", 0.3)
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        host = session.host
        before = (host.host_link, host.room_link.link)
        with pytest.raises(Conflict, match="does not answer"):
            await host.go_online(f"ws://127.0.0.1:{free_port()}")
        assert (host.host_link, host.room_link.link) == before
        assert host.relay.link is None
        with pytest.raises(Conflict):
            host.handover.require_allowed()
        monkeypatch.setattr(bootstrap, "RELAY_ANSWER_S", 10)
        await host.go_online(relay.url)
        host.handover.require_allowed()


async def test_a_refusal_by_the_relay_is_the_reason_given(
    tmp_path: Path, relay: RelayServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def refused(self: RelayLink, _: object) -> None:
        self._status(False, "too many sessions", 1)  # pyright: ignore[reportPrivateUsage]
        await asyncio.sleep(3600)

    monkeypatch.setattr(bootstrap, "RELAY_ANSWER_S", 0.3)
    monkeypatch.setattr(RelayLink, "serve", refused)
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        with pytest.raises(Conflict, match="too many sessions"):
            await session.host.go_online(relay.url)
        assert session.host.host_link == session.host.local_link


async def test_a_room_shared_in_a_channel_or_being_handed_over_stays_on_the_relay(
    tmp_path: Path,
) -> None:
    async with running_session(tmp_path, relayed=True, provider=FakeProvider()) as session:
        host = session.host
        host.shown = SimpleNamespace(channel="ch_1")  # pyright: ignore[reportAttributeAccessIssue]
        with pytest.raises(Conflict, match="channel"):
            await host.go_offline()
        host.shown = None
        host.handover.begin("p_1")
        host.handover.accept(seal_key="k", host_key="k")
        with pytest.raises(Conflict, match="handed over"):
            await host.go_offline()
        assert host.relay.link is not None


async def test_switching_back_and_forth_at_once_ends_in_one_place(
    tmp_path: Path, relay: RelayServer
) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider()) as session:
        host = session.host
        async with asyncio.timeout(20):
            await asyncio.gather(
                host.go_online(relay.url), host.go_online(relay.url), host.go_offline()
            )
        assert host.relay.link is None
        assert host.host_link == host.local_link
