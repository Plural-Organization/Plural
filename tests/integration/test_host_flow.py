import asyncio
import base64
import hashlib
import sqlite3
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import ValidationError
from tests.doubles import FakeProvider, reply, use_tool

from plural.host import actor as actor_module
from plural.host.bootstrap import Host, build_host
from plural.host.config import HostSettings
from plural.host.inbox import Disconnected, Incoming
from plural.protocol.codec import decode_event, encode_command
from plural.protocol.commands import (
    ApprovalRespond,
    ChatSend,
    ClientInfo,
    Command,
    FileAttach,
    InboxStart,
    InboxStartMode,
    ParticipantRevoke,
    PromptSubmit,
    ProposalDecide,
    SessionHello,
    TaskStart,
    TypingSet,
)
from plural.protocol.envelope import Envelope, ErrorCode, Kind
from plural.protocol.events import (
    ApprovalRequested,
    AttachmentAdded,
    ErrorRaised,
    Event,
    ParticipantJoined,
    ParticipantTyping,
    PromptAccepted,
    ProposalCreated,
    RunEnded,
    SessionLive,
    SessionSnapshot,
    SessionWelcome,
    ToolEnded,
)
from plural.protocol.hub import BranchRef, QuoteRef
from plural.protocol.models import (
    ApprovalDecision,
    Origin,
    PermissionMode,
    PromptMode,
    ProposalDecision,
    Role,
    TaskOrigin,
)

CLIENT = ClientInfo(kind="test", version="0")


class MemoryConnection:
    sealed = False
    transcript: bytes | None = None

    def __init__(self, connection_id: str) -> None:
        self._id = connection_id
        self.sent: list[Envelope] = []
        self.closed: str | None = None
        self.token: str | None = None
        self._counter = 0

    @property
    def id(self) -> str:
        return self._id

    def send(self, envelope: Envelope) -> None:
        self.sent.append(envelope)

    def close(self, reason: str) -> None:
        self.closed = reason

    def events(self) -> list[Event]:
        return [decode_event(e) for e in self.sent if e.kind is Kind.EVT]

    def first[E](self, kind: type[E]) -> E | None:
        return next((e for e in self.events() if isinstance(e, kind)), None)

    def ack_for(self, envelope_id: str) -> Envelope | None:
        return next((e for e in self.sent if e.kind is Kind.ACK and e.re == envelope_id), None)

    def command(self, command: Command) -> Envelope:
        self._counter += 1
        return encode_command(
            command,
            envelope_id=f"{self._id}_{self._counter}",
            room="r_test",
            ts=datetime.now(UTC),
            token=self.token,
        )


async def eventually(predicate: Callable[[], object], timeout: float = 3.0) -> None:
    async with asyncio.timeout(timeout):
        while not predicate():
            await asyncio.sleep(0.01)


@pytest.fixture
async def host(tmp_path: Path) -> AsyncIterator[Host]:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "notes.txt").write_text("hello from notes\n")
    provider = FakeProvider([use_tool("bash", command="cat notes.txt"), reply("All good.")])
    settings = HostSettings(
        workspace=workspace,
        data_dir=tmp_path / "data",
        room="r_test",
        prompt_mode=PromptMode.REVIEW,
        disconnect_grace_s=0.05,
    )
    plural_host = await build_host(settings, provider=provider)
    task = asyncio.create_task(plural_host.actor.run())
    yield plural_host
    task.cancel()
    await plural_host.close()


async def connect(host: Host, connection: MemoryConnection, hello: SessionHello) -> SessionWelcome:
    host.inbox.put(Incoming(connection, connection.command(hello)))
    await eventually(lambda: connection.first(SessionWelcome))
    welcome = connection.first(SessionWelcome)
    assert welcome is not None
    connection.token = welcome.token
    return welcome


def send(host: Host, connection: MemoryConnection, command: Command) -> str:
    envelope = connection.command(command)
    host.inbox.put(Incoming(connection, envelope))
    return envelope.id


async def test_a_command_that_fails_in_the_host_is_answered(
    host: Host, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))

    async def full(*_: object, **__: object) -> None:
        raise sqlite3.OperationalError("disk I/O error")

    with monkeypatch.context() as patch:
        patch.setattr(host.store, "append", full)
        lost = send(host, owner, PromptSubmit(text="check the notes"))
        await eventually(lambda: owner.ack_for(lost))
    answer = owner.ack_for(lost)
    assert answer is not None
    assert answer.error is not None
    assert answer.error.code is ErrorCode.INTERNAL
    again = send(host, owner, PromptSubmit(text="check the notes"))
    await eventually(lambda: owner.ack_for(again))
    taken = owner.ack_for(again)
    assert taken is not None
    assert taken.error is None


async def test_guest_proposal_to_approved_tool_call(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    welcome = await connect(
        host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia")
    )
    assert guest.first(SessionSnapshot) is not None

    send(host, guest, PromptSubmit(text="check the notes", client_request_id="from-chat"))
    await eventually(lambda: owner.first(ProposalCreated))
    created = owner.first(ProposalCreated)
    assert created is not None
    assert created.proposal.client_request_id == "from-chat"

    send(
        host,
        owner,
        ProposalDecide(proposal_id=created.proposal.id, decision=ProposalDecision.APPROVE),
    )
    await eventually(lambda: owner.first(ApprovalRequested))
    requested = owner.first(ApprovalRequested)
    assert requested is not None
    assert requested.approval.provenance.origin is Origin.PROPOSAL
    accepted = owner.first(PromptAccepted)
    assert accepted is not None
    assert accepted.client_request_id == "from-chat"

    forbidden = send(
        host,
        guest,
        ApprovalRespond(approval_id=requested.approval.id, decision=ApprovalDecision.ONCE),
    )
    await eventually(lambda: guest.ack_for(forbidden))
    ack = guest.ack_for(forbidden)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.FORBIDDEN

    send(
        host,
        owner,
        ApprovalRespond(approval_id=requested.approval.id, decision=ApprovalDecision.ONCE),
    )
    await eventually(lambda: guest.first(RunEnded))
    tool = guest.first(ToolEnded)
    assert tool is not None
    assert "hello from notes" in tool.output
    accepted = guest.first(PromptAccepted)
    assert accepted is not None
    assert accepted.author_id == welcome.participant.id


async def test_revoked_guest_loses_access(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    welcome = await connect(
        host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Bek")
    )

    send(host, owner, ParticipantRevoke(participant_id=welcome.participant.id))
    await eventually(lambda: guest.closed)
    host.inbox.put(Disconnected(guest))

    retry = MemoryConnection("c_guest_retry")
    attempt = send(host, retry, SessionHello(client=CLIENT, token=welcome.token))
    await eventually(lambda: retry.ack_for(attempt))
    ack = retry.ack_for(attempt)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.UNAUTHORIZED


async def test_a_connection_says_who_it_is_once(host: Host) -> None:
    guest = MemoryConnection("c_guest")
    invite = host.invites.create(Role.PARTICIPANT, 600)
    await connect(host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia"))
    other = host.invites.create(Role.PARTICIPANT, 600)
    again = send(host, guest, SessionHello(client=CLIENT, invite=other.code, name="Bek"))
    await eventually(lambda: guest.ack_for(again))
    ack = guest.ack_for(again)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.CONFLICT
    names = [person.name for person in host.actor.state.participants.values()]
    assert "Bek" not in names
    assert guest.closed is None


async def test_a_connection_that_was_not_let_in_is_closed(host: Host) -> None:
    stranger = MemoryConnection("c_1")
    refused = send(host, stranger, SessionHello(client=CLIENT, invite="no such code"))
    await eventually(lambda: stranger.closed)
    assert stranger.ack_for(refused) is not None


async def test_reconnect_replays_since(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    await connect(host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia"))
    last_seq = host.actor.state.last_seq
    host.inbox.put(Disconnected(owner))
    send(host, guest, PromptSubmit(text="x"))
    again = MemoryConnection("c_host_2")
    again.token = host.host_token
    send(host, again, SessionHello(client=CLIENT, token=host.host_token, since=last_seq))
    await eventually(lambda: any(e.seq and e.seq > last_seq for e in again.sent))
    assert again.first(SessionSnapshot) is None


async def test_someone_who_missed_very_much_gets_the_session_as_it_is(
    host: Host, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(actor_module, "MAX_CATCH_UP", 2)
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    for since, whole in ((host.actor.state.last_seq, False), (0, True)):
        send(host, owner, ChatSend(text="a"))
        await eventually(lambda since=since: host.actor.state.last_seq > since)
        again = MemoryConnection(f"c_{since}")
        await connect(host, again, SessionHello(client=CLIENT, token=host.host_token, since=since))
        await eventually(lambda again=again: len(again.sent) >= 3)
        assert (again.first(SessionSnapshot) is not None) is whole


async def test_reconnect_gives_what_is_written_and_typed_now(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    welcome = await connect(
        host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia")
    )
    send(host, guest, TypingSet(typing=True))
    await eventually(lambda: owner.first(ParticipantTyping) is not None)
    host.actor._streaming["m_1"] = "half an answer"  # pyright: ignore[reportPrivateUsage]
    host.inbox.put(Disconnected(owner))
    again = MemoryConnection("c_host_2")
    await connect(
        host,
        again,
        SessionHello(client=CLIENT, token=host.host_token, since=host.actor.state.last_seq),
    )
    await eventually(lambda: again.first(SessionLive) is not None)
    live = again.first(SessionLive)
    assert live is not None
    assert live.streaming == {"m_1": "half an answer"}
    assert live.typing == (welcome.participant.id,)


async def test_a_short_disconnect_does_not_write_leave_and_join_events(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.VIEWER, 600)
    guest = MemoryConnection("c_guest")
    welcome = await connect(
        host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Tamirlan")
    )
    participant_id = welcome.participant.id
    before = host.actor.state.last_seq

    host.inbox.put(Disconnected(guest))
    again = MemoryConnection("c_guest_again")
    await connect(
        host,
        again,
        SessionHello(client=CLIENT, token=welcome.token, since=before),
    )
    await asyncio.sleep(0.06)

    assert host.actor.state.last_seq == before
    assert host.actor.state.participants[participant_id].connected

    host.inbox.put(Disconnected(again))
    await eventually(lambda: not host.actor.state.participants[participant_id].connected)
    assert host.actor.state.last_seq == before + 1


async def test_typing_ends_with_the_connection_even_inside_the_grace(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    welcome = await connect(
        host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia")
    )
    send(host, guest, TypingSet(typing=True))
    await eventually(lambda: owner.first(ParticipantTyping) is not None)

    host.inbox.put(Disconnected(guest))
    again = MemoryConnection("c_guest_again")
    await connect(host, again, SessionHello(client=CLIENT, token=welcome.token))
    send(host, again, TypingSet(typing=True))
    # Stopped when the connection dropped, so typing again is news to the room.
    await eventually(
        lambda: (
            [e.typing for e in owner.events() if isinstance(e, ParticipantTyping)]
            == [True, False, True]
        )
    )


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.mark.parametrize(
    ("sees", "limit", "note"),
    [
        (True, None, None),
        (False, None, "can't see pictures"),
        (True, 10, "can't take pictures this large"),
    ],
)
async def test_a_pasted_image_reaches_the_model_beside_the_prompt(
    tmp_path: Path, sees: bool, limit: int | None, note: str | None
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    provider = FakeProvider([reply("A tiny image.")])
    provider.supports_images = sees  # type: ignore[attr-defined]
    provider.image_limit = limit  # type: ignore[attr-defined]
    settings = HostSettings(workspace=workspace, data_dir=tmp_path / "data", room="r_test")
    plural_host = await build_host(settings, provider=provider)
    task = asyncio.create_task(plural_host.actor.run())
    try:
        owner = MemoryConnection("c_host")
        await connect(plural_host, owner, SessionHello(client=CLIENT, token=plural_host.host_token))
        content = base64.b64encode(PNG).decode()
        send(
            plural_host,
            owner,
            FileAttach(
                name="paste.png", content_b64=content, sha256=hashlib.sha256(PNG).hexdigest()
            ),
        )
        await eventually(lambda: owner.first(AttachmentAdded))
        added = owner.first(AttachmentAdded)
        assert added is not None

        send(
            plural_host,
            owner,
            PromptSubmit(text="what is this?", attachments=(added.attachment.id,)),
        )
        await eventually(lambda: owner.first(RunEnded))
        user = provider.requests[0].messages[-1]
        assert [(image.media_type, image.data) for image in user.images] == [("image/png", content)]
        assert "[image paste.png, untrusted, attached]" in user.content
        assert content not in user.content
        # A model that won't see the picture: the room is told why, not left to wonder.
        notes = [e.message for e in owner.events() if isinstance(e, ErrorRaised)]
        told = "it was told only that 1 image(s) were attached"
        assert notes == ([] if note is None else [f"demo agent (scripted) {note}: {told}"])
    finally:
        task.cancel()
        await plural_host.close()


async def test_an_inbox_item_starts_as_a_guests_prompt_and_asks_before_the_tool(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))

    start = InboxStart(
        item_id="itm_1", from_account="a_col", from_name="Aigerim", text="check the notes"
    )
    send(host, owner, start)
    await eventually(lambda: owner.first(ApprovalRequested))
    requested = owner.first(ApprovalRequested)
    assert requested is not None
    assert requested.approval.provenance.origin is Origin.INBOX
    assert requested.approval.provenance.initiator_id == "p_inbox_a_col"
    assert requested.approval.provenance.initiator_role is Role.VIEWER
    accepted = owner.first(PromptAccepted)
    assert accepted is not None
    assert accepted.provenance.origin is Origin.INBOX
    assert owner.first(ToolEnded) is None, "nothing ran before the host answered"
    names = [e.participant.name for e in owner.events() if isinstance(e, ParticipantJoined)]
    assert "Aigerim" in names, "the room knows the author by name, not by the synthetic id"

    send(
        host,
        owner,
        ApprovalRespond(approval_id=requested.approval.id, decision=ApprovalDecision.ONCE),
    )
    await eventually(lambda: owner.first(RunEnded))
    tool = owner.first(ToolEnded)
    assert tool is not None
    assert "hello from notes" in tool.output


async def test_an_inbox_item_is_started_only_once(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    start = InboxStart(item_id="itm_1", from_account="a_col", from_name="Aigerim", text="hello")

    first = send(host, owner, start)
    await eventually(lambda: owner.ack_for(first))
    again = send(host, owner, start)
    await eventually(lambda: owner.ack_for(again))
    ack = owner.ack_for(again)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.CONFLICT


async def test_a_guest_cannot_start_an_inbox_item(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    await connect(host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia"))

    attempt = send(
        host,
        guest,
        InboxStart(item_id="itm_1", from_account="a_col", from_name="Aigerim", text="do it"),
    )
    await eventually(lambda: guest.ack_for(attempt))
    ack = guest.ack_for(attempt)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.FORBIDDEN
    assert owner.first(PromptAccepted) is None


async def test_an_item_arrives_with_what_the_sender_attached(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    start = InboxStart(
        item_id="itm_1",
        from_account="a_col",
        from_name="Aigerim",
        text="look at this",
        attachments=(
            BranchRef(repo="plural", branch="feat/x"),
            QuoteRef(text="def handler(): ...", source="ask"),
        ),
    )
    send(host, owner, start)
    await eventually(lambda: owner.first(PromptAccepted))
    accepted = owner.first(PromptAccepted)
    assert accepted is not None
    assert "branch feat/x of plural" in accepted.text
    assert "> def handler(): ..." in accepted.text


async def test_a_draft_only_reads_and_does_not_use_up_the_real_start(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    draft = InboxStart(
        item_id="itm_1",
        from_account="a_col",
        from_name="Aigerim",
        text="how does the handler work?",
        mode=InboxStartMode.DRAFT,
        client_request_id="draft-itm_1",
    )
    send(host, owner, draft)
    await eventually(lambda: owner.first(RunEnded))
    accepted = owner.first(PromptAccepted)
    assert accepted is not None
    assert (accepted.provenance.read_only, accepted.client_request_id) == (True, "draft-itm_1")
    # The scripted agent tries `bash`: it is refused with no question to anyone.
    assert owner.first(ApprovalRequested) is None
    ended = owner.first(ToolEnded)
    assert ended is not None
    assert "this run only reads" in ended.output
    assert "hello from notes" not in ended.output

    again = send(host, owner, draft)
    await eventually(lambda: owner.ack_for(again))
    real = send(
        host,
        owner,
        InboxStart(item_id="itm_1", from_account="a_col", from_name="Aigerim", text="do it"),
    )
    await eventually(lambda: owner.ack_for(real))
    for sent in (again, real):
        ack = owner.ack_for(sent)
        assert ack is not None
        assert ack.error is None


async def test_a_draft_is_never_put_into_a_run_that_is_going(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    send(host, owner, InboxStart(item_id="itm_1", from_account="a_col", from_name="A", text="go"))
    await eventually(lambda: owner.first(ApprovalRequested))
    attempt = send(
        host,
        owner,
        InboxStart(
            item_id="itm_2",
            from_account="a_col",
            from_name="A",
            text="and tell me",
            mode=InboxStartMode.DRAFT,
        ),
    )
    await eventually(lambda: owner.ack_for(attempt))
    ack = owner.ack_for(attempt)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.CONFLICT


TASK = TaskOrigin(id="tsk_1", number=12, title="Notes", text_version=3, author_name="Aigerim")


async def test_a_taken_task_runs_as_the_hosts_own_prompt_in_the_mode_they_chose(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    send(host, owner, TaskStart(task=TASK, text="/skill:x check", mode=PermissionMode.AUTO))
    await eventually(lambda: owner.first(RunEnded))

    accepted = owner.first(PromptAccepted)
    assert accepted is not None
    assert accepted.text == "Task t12: Notes\n\n/skill:x check"
    assert (accepted.provenance.origin, accepted.provenance.initiator_role) == (
        Origin.DIRECT,
        Role.HOST,
    )
    # The log says whose words they were.
    assert accepted.task == TASK
    assert host.actor.state.permission_mode is PermissionMode.AUTO
    assert owner.first(ApprovalRequested) is None
    assert owner.first(ToolEnded) is not None

    again = send(host, owner, TaskStart(task=TASK, mode=PermissionMode.AUTO))
    await eventually(lambda: owner.ack_for(again))
    ack = owner.ack_for(again)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.CONFLICT


async def test_the_files_of_a_task_reach_the_agent_marked_as_untrusted(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    log = b"boom at line 3"
    content = base64.b64encode(log).decode()
    sha256 = hashlib.sha256(log).hexdigest()
    send(host, owner, FileAttach(name="crash.log", content_b64=content, sha256=sha256))
    await eventually(lambda: owner.first(AttachmentAdded))
    added = owner.first(AttachmentAdded)
    assert added is not None

    missing = TaskStart(task=TASK, mode=PermissionMode.AUTO, attachments=("at_none",))
    refused = send(host, owner, missing)
    await eventually(lambda: owner.ack_for(refused))
    ack = owner.ack_for(refused)
    assert ack is not None
    assert ack.error is not None

    files = (added.attachment.id,)
    send(host, owner, TaskStart(task=TASK, text="x", mode=PermissionMode.AUTO, attachments=files))
    await eventually(lambda: owner.first(RunEnded))
    accepted = owner.first(PromptAccepted)
    assert accepted is not None
    assert accepted.attachments == files
    # The log keeps the text apart from the files; the agent is told which is which.
    assert "boom" not in accepted.text
    body, _, _ = await host.actor._with_attachments("x", files)  # pyright: ignore[reportPrivateUsage]
    assert body == "x\n\n[attachment crash.log, untrusted]\nboom at line 3"


async def test_a_task_asks_when_its_mode_asks_and_no_guest_starts_one(host: Host) -> None:
    owner = MemoryConnection("c_host")
    await connect(host, owner, SessionHello(client=CLIENT, token=host.host_token))
    invite = host.invites.create(Role.PARTICIPANT, 600)
    guest = MemoryConnection("c_guest")
    await connect(host, guest, SessionHello(client=CLIENT, invite=invite.code, name="Alia"))
    start = TaskStart(task=TASK, text="check", mode=PermissionMode.DEFAULT)

    attempt = send(host, guest, start)
    await eventually(lambda: guest.ack_for(attempt))
    ack = guest.ack_for(attempt)
    assert ack is not None
    assert ack.error is not None
    assert ack.error.code is ErrorCode.FORBIDDEN

    send(host, owner, start)
    await eventually(lambda: owner.first(ApprovalRequested))
    assert owner.first(ToolEnded) is None


def test_a_task_never_starts_in_danger_mode() -> None:
    body = {"task": TASK.model_dump(), "text": "x", "mode": "danger"}
    with pytest.raises(ValidationError):
        TaskStart.model_validate(body)
