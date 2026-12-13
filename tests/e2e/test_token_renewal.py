import asyncio
from pathlib import Path

from plural.protocol.commands import TypingSet
from plural.protocol.events import ParticipantTyping, SessionWelcome
from tests.doubles import FakeProvider, reply
from tests.e2e.support import running_session

TTL_S = 1


async def test_a_connection_open_longer_than_a_token_lives_keeps_working(tmp_path: Path) -> None:
    async with running_session(
        tmp_path,
        relayed=False,
        provider=FakeProvider([reply("ok")]),
        overrides={"token_ttl_s": TTL_S},
    ) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await asyncio.sleep(TTL_S * 1.6)

        # Renewed while it was here: a command after the first token ran out goes through.
        await guest.client.send(TypingSet(typing=True))
        assert (await owner.next(ParticipantTyping)).typing is True
        assert sum(isinstance(event, SessionWelcome) for event in guest.events) >= 2


async def test_the_hosts_own_link_still_lets_it_in_after_a_day(tmp_path: Path) -> None:
    async with running_session(
        tmp_path,
        relayed=False,
        provider=FakeProvider([reply("ok")]),
        overrides={"token_ttl_s": TTL_S},
    ) as session:
        first = session.host.host_link
        await asyncio.sleep(TTL_S * 1.6)

        assert session.host.host_link != first
        owner = await session.owner()
        assert owner.client.projection.me_id == "p_host"
