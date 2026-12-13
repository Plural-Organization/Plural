"""The host's own new device pairs from the room, with a yes at the computer (ADR 0039)."""

import asyncio

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_host_flow import CLIENT, MemoryConnection
from test_hub_join import Shared
from test_hub_join import shared as shared

from plural.daemon.confirm import ConfirmUnavailable
from plural.daemon.remote.store import RemoteStore
from plural.host.inbox import Disconnected, Incoming
from plural.protocol.commands import DeviceProof, SessionHello
from plural.protocol.envelope import Envelope, ErrorInfo
from plural.protocol.events import JoinPending, SessionWelcome
from plural.protocol.models import HOST_PARTICIPANT_ID
from plural.security.device_proof import join_message
from plural.security.tokens import TokenSigner

TRANSCRIPT = b"plural-room:1\nr_test\nhost\nguest\nfresh"


class Asked:
    """The computer's dialog, answered by the test."""

    def __init__(self, answer: bool | None) -> None:
        self.answer = answer
        self.questions: list[str] = []

    async def ask(self, question: str) -> bool:
        self.questions.append(question)
        if self.answer is None:
            raise ConfirmUnavailable("no dialog on this computer")
        return self.answer


def phone() -> TokenSigner:
    return TokenSigner(Ed25519PrivateKey.generate())


def sealed(connection: MemoryConnection) -> MemoryConnection:
    connection.transcript = TRANSCRIPT
    return connection


def offer(device: TokenSigner) -> DeviceProof:
    signature = device.prove(join_message(TRANSCRIPT))
    return DeviceProof(
        key=device.verifier.public_b64(), signature=signature, name="iPhone · Safari"
    )


async def knock(
    shared: Shared, account: str, device: TokenSigner
) -> tuple[MemoryConnection, ErrorInfo | None]:
    # The accounts key is read in the background as the host starts.
    async with asyncio.timeout(10):
        while True:
            connection = sealed(shared.connection())
            hello = SessionHello(client=CLIENT, hub=shared.proof(account), device=offer(device))
            error = await shared.hello(connection, hello)
            if error is None or "cannot check passes yet" not in error.message:
                return connection, error
            await asyncio.sleep(0.02)


def store(shared: Shared) -> RemoteStore:
    return RemoteStore(shared.tmp_path / "data")


@pytest.fixture
def dialog(shared: Shared) -> Asked:
    asked = Asked(answer=True)
    shared.host.actor._confirm = asked  # pyright: ignore[reportPrivateUsage]
    return asked


async def test_the_hosts_new_device_waits_for_a_yes_and_is_the_host(
    shared: Shared, dialog: Asked
) -> None:
    device = phone()
    connection, error = await knock(shared, "a_dev", device)
    assert error is None
    pending = connection.first(JoinPending)
    assert pending is not None
    assert pending.device
    assert "iPhone · Safari" in dialog.questions[0]
    welcome = connection.first(SessionWelcome)
    assert welcome is not None
    assert welcome.participant.id == HOST_PARTICIPANT_ID
    paired = store(shared).load().device(device.verifier.public_b64())
    assert paired is not None
    assert paired.account == "a_dev"
    assert not any(person.startswith("p_hub_") for person in shared.people())

    # Next time it is known: no question.
    again, error = await knock(shared, "a_dev", device)
    assert error is None
    assert len(dialog.questions) == 1
    assert again.first(JoinPending) is None


@pytest.mark.parametrize("answer", [False, None])
async def test_a_no_or_no_dialog_pairs_nothing(
    shared: Shared, dialog: Asked, answer: bool | None
) -> None:
    dialog.answer = answer
    device = phone()
    _, error = await knock(shared, "a_dev", device)
    assert error is not None
    assert error.code == "unauthorized"
    assert store(shared).load().device(device.verifier.public_b64()) is None


async def test_someone_elses_device_key_is_ignored(shared: Shared, dialog: Asked) -> None:
    connection, error = await knock(shared, "a_mem", phone())
    assert error is None
    assert dialog.questions == []
    welcome = connection.first(SessionWelcome)
    assert welcome is not None
    assert welcome.participant.id == "p_hub_a_mem"


async def test_a_device_in_another_persons_browser_is_refused(
    shared: Shared, dialog: Asked
) -> None:
    device = phone()
    store(shared).add_device(device.verifier.public_b64(), "iPhone", account="a_dev")
    _, error = await knock(shared, "a_mem", device)
    assert error is not None
    assert "another account" in error.message


async def test_a_device_that_leaves_while_asked_is_not_let_in(
    shared: Shared, dialog: Asked
) -> None:
    gate = asyncio.Event()
    asked = dialog.ask

    async def slow(question: str) -> bool:
        await gate.wait()
        return await asked(question)

    dialog.ask = slow  # type: ignore[method-assign]
    await knock(shared, "a_mem", phone())  # until the host can read passes
    connection = sealed(shared.connection())
    hello = SessionHello(client=CLIENT, hub=shared.proof("a_dev"), device=offer(phone()))
    envelope = connection.command(hello)
    shared.host.inbox.put(Incoming(connection, envelope))
    async with asyncio.timeout(10):
        while connection.first(JoinPending) is None:
            await asyncio.sleep(0.02)
    shared.host.inbox.put(Disconnected(connection))
    gate.set()
    await asyncio.sleep(0.2)
    assert connection.first(SessionWelcome) is None


async def test_two_connections_of_one_new_device_wait_for_one_question(
    shared: Shared, dialog: Asked
) -> None:
    # A page that opens the room twice at once (a reload, a second view) asks once and comes in
    # as the host on both, instead of the second being refused while the first is asked.
    gate = asyncio.Event()
    asked = dialog.ask

    async def slow(question: str) -> bool:
        await gate.wait()
        return await asked(question)

    await knock(shared, "a_mem", phone())  # until the host can read passes
    dialog.ask = slow  # type: ignore[method-assign]
    device = phone()
    connections = [sealed(shared.connection()) for _ in range(2)]
    envelopes: list[Envelope] = []
    for connection in connections:
        hello = SessionHello(client=CLIENT, hub=shared.proof("a_dev"), device=offer(device))
        envelopes.append(connection.command(hello))
        shared.host.inbox.put(Incoming(connection, envelopes[-1]))
    async with asyncio.timeout(10):
        while any(connection.first(JoinPending) is None for connection in connections):
            await asyncio.sleep(0.02)
    gate.set()
    for connection, envelope in zip(connections, envelopes, strict=True):
        assert await shared.answered(connection, envelope.id) is None
        welcome = connection.first(SessionWelcome)
        assert welcome is not None
        assert welcome.participant.id == HOST_PARTICIPANT_ID
    assert len(dialog.questions) == 1
