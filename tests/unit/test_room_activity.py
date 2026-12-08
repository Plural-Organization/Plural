"""The line a channel shows of a room before anyone opens it."""

from datetime import UTC, datetime

from plural.host.hub import activity_of, status_of
from plural.protocol.hub import RoomStatus
from plural.protocol.models import (
    ApprovalView,
    EntryKind,
    JoinRequestView,
    Origin,
    Provenance,
    Role,
    RunView,
    SessionState,
    ToolCallView,
    ToolRisk,
    TranscriptEntry,
)

ME = Provenance(initiator_id="p_1", initiator_role=Role.HOST, origin=Origin.DIRECT)


def said(text: str) -> TranscriptEntry:
    return TranscriptEntry(id="e_1", kind=EntryKind.ASSISTANT, text=text)


def ran(name: str, subject: str) -> TranscriptEntry:
    call = ToolCallView(id="c_1", name=name, risk=ToolRisk.EXEC, subject=subject)
    return TranscriptEntry(id="e_2", kind=EntryKind.TOOL, tool=call)


def test_a_quiet_room_shows_the_last_thing_said_in_one_line() -> None:
    assert activity_of(SessionState()) is None
    state = SessionState(transcript=(said("## Done\nAll 42 tests pass."), ran("bash", "npm test")))
    # A tool that ran before the agent went quiet is not what it does now.
    assert activity_of(state) == "Done"
    long = SessionState(transcript=(said("x" * 400),))
    assert len(activity_of(long) or "") == 160


def test_a_working_room_shows_its_tool_and_a_waiting_one_what_it_waits_for() -> None:
    running = SessionState(
        transcript=(said("Looking"), ran("bash", "npm test")),
        run=RunView(id="r_1", prompt_id="p_1", provenance=ME),
    )
    assert activity_of(running) == "Running bash npm test"
    call = ToolCallView(id="c_2", name="edit", risk=ToolRisk.WRITE, subject="src/auth.ts")
    approval = ApprovalView(id="a_1", call=call, provenance=ME, timeout_at=datetime.now(UTC))
    waiting = running.model_copy(update={"approvals": {"a_1": approval}})
    assert activity_of(waiting) == "Waits for approval: edit src/auth.ts"


def test_a_room_waits_while_anyone_waits_for_its_host() -> None:
    assert status_of(SessionState()) is RoomStatus.IDLE
    running = SessionState(run=RunView(id="r_1", prompt_id="p_1", provenance=ME))
    assert status_of(running) is RoomStatus.RUNNING
    knock = JoinRequestView(id="j_1", name="x", client="web", requested_at=datetime.now(UTC))
    assert (
        status_of(running.model_copy(update={"join_requests": {"j_1": knock}}))
        is RoomStatus.WAITING
    )
