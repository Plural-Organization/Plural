import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from plural.client.projection import Projection
from plural.protocol.events import (
    AccessRequested,
    AccessResolved,
    AdmissionChanged,
    AgentChanged,
    ApprovalRequested,
    ApprovalResolved,
    ApproverChanged,
    AttachmentAdded,
    BriefingDelivered,
    BriefingImported,
    BriefingRequested,
    BriefingResolved,
    BriefingSharingChanged,
    ChatModeChanged,
    ChatPosted,
    ContextCompacted,
    DelegationAccepted,
    DelegationFinished,
    DelegationRequested,
    Event,
    EventRecord,
    GuestAgentChanged,
    HelperChanged,
    HostHandedOver,
    HostHandoverAccepted,
    HostHandoverEnded,
    HostHandoverOffered,
    JoinRequested,
    JoinResolved,
    MessageDelta,
    MessageEnded,
    MessageStarted,
    ParticipantJoined,
    ParticipantLeft,
    ParticipantRevoked,
    ParticipantRoleChanged,
    PeerAsked,
    PeerResolved,
    PolicyRuleAdded,
    PolicyRuleRemoved,
    PreviewChanged,
    PromptAccepted,
    PromptDequeued,
    PromptModeChanged,
    ProposalApproved,
    ProposalCreated,
    ProposalRejected,
    QuestionAnswered,
    QuestionAsked,
    RunEnded,
    RunStarted,
    ToolEnded,
    ToolStarted,
)
from plural.protocol.models import (
    AccessDecision,
    AccessRequestView,
    AdmissionMode,
    ApprovalDecision,
    ApprovalView,
    AttachmentMeta,
    BriefingDecision,
    BriefingImportView,
    BriefingRequestView,
    BriefingSharing,
    ChatMode,
    DelegationOutcome,
    DelegationView,
    Delivery,
    DequeueReason,
    GuestAgent,
    HandoverEnd,
    HelperView,
    JoinDecision,
    JoinRequestView,
    Origin,
    Participant,
    PeerRequestView,
    PolicyAction,
    PolicyRuleView,
    PreviewView,
    PromptMode,
    ProposalView,
    Provenance,
    QuestionItem,
    QuestionOption,
    QuestionView,
    Role,
    RunEndReason,
    ToolCallView,
    ToolRisk,
    Usage,
)

OUTPUT = Path(__file__).resolve().parents[1] / "client" / "test" / "fixtures" / "golden.json"
START = datetime(2026, 10, 26, 12, 0, tzinfo=UTC)

HOST = Participant(id="p_host", name="vlad", role=Role.HOST, connected=True)
ALIA = Participant(id="p_alia", name="Alia", role=Role.PARTICIPANT, connected=True)
BEK_ONE = Participant(id="p_bek1111", name="Bek", role=Role.PARTICIPANT, connected=True)
BEK_TWO = Participant(id="p_bek2222", name="Bek", role=Role.VIEWER, connected=True)

DIRECT = Provenance(initiator_id="p_host", initiator_role=Role.HOST, origin=Origin.DIRECT)
VIA_PROPOSAL = Provenance(
    initiator_id="p_alia", initiator_role=Role.PARTICIPANT, origin=Origin.PROPOSAL
)
OPEN_GUEST = Provenance(
    initiator_id="p_alia", initiator_role=Role.PARTICIPANT, origin=Origin.DIRECT
)

LS = ToolCallView(id="t1", name="bash", risk=ToolRisk.EXEC, subject="ls -la")
EDIT = ToolCallView(id="t2", name="edit", risk=ToolRisk.WRITE, subject="calc.py")
LONG_OUTPUT = "\n".join(f"line {number}" for number in range(30))


def _approval() -> ApprovalView:
    return ApprovalView(
        id="ap_1",
        call=LS,
        provenance=VIA_PROPOSAL,
        timeout_at=START + timedelta(minutes=2),
        suggested_patterns=("ls*",),
    )


def _question(question_id: str) -> QuestionView:
    return QuestionView(
        id=question_id,
        asked_of="p_host",
        items=(
            QuestionItem(
                question="Which database?",
                header="Database",
                options=(QuestionOption(label="Redis"), QuestionOption(label="SQLite")),
            ),
        ),
        asked_at=START,
    )


def _delegation(delegation_id: str) -> DelegationView:
    return DelegationView(
        id=delegation_id, to="p_alia", task="Run the iOS tests", requested_at=START
    )


def _peer(request_id: str) -> PeerRequestView:
    return PeerRequestView(
        id=request_id,
        participant_id="p_alia",
        name="alia",
        from_repo="frontend",
        text="What does POST /orders take?",
        asked_at=START,
    )


def _steps() -> list[tuple[str, Event]]:
    return [
        ("record", AgentChanged(agent="demo agent (scripted)")),
        ("record", ParticipantJoined(participant=HOST)),
        ("record", ParticipantJoined(participant=ALIA)),
        ("record", ParticipantJoined(participant=BEK_ONE)),
        ("record", ParticipantJoined(participant=BEK_TWO)),
        ("record", ParticipantRoleChanged(participant_id="p_bek2222", role=Role.PARTICIPANT)),
        ("record", ParticipantLeft(participant_id="p_bek1111")),
        (
            "record",
            AccessRequested(
                request=AccessRequestView(
                    participant_id="p_bek2222",
                    name="Bek",
                    note="can I try the fix?",
                    requested_at=START,
                )
            ),
        ),
        (
            "record",
            AccessResolved(
                participant_id="p_bek2222", decision=AccessDecision.DENIED, decided_by="p_host"
            ),
        ),
        (
            "record",
            AccessRequested(
                request=AccessRequestView(
                    participant_id="p_bek2222", name="Bek", requested_at=START
                )
            ),
        ),
        (
            "record",
            AccessResolved(
                participant_id="p_bek2222", decision=AccessDecision.GRANTED, decided_by="p_host"
            ),
        ),
        ("record", ParticipantRoleChanged(participant_id="p_bek2222", role=Role.PARTICIPANT)),
        ("record", ParticipantRoleChanged(participant_id="p_bek2222", role=Role.VIEWER)),
        (
            "record",
            AccessRequested(
                request=AccessRequestView(
                    participant_id="p_bek2222", name="Bek", requested_at=START
                )
            ),
        ),
        ("record", BriefingSharingChanged(mode=BriefingSharing.ORGANIZATION)),
        (
            "record",
            BriefingRequested(
                request=BriefingRequestView(
                    id="b_1",
                    participant_id="p_alia",
                    name="Alia",
                    focus="how was the login fixed?",
                    update=False,
                    requested_at=START,
                )
            ),
        ),
        (
            "record",
            BriefingResolved(
                request_id="b_1",
                participant_id="p_alia",
                decision=BriefingDecision.GRANTED,
            ),
        ),
        (
            "record",
            BriefingDelivered(request_id="b_1", to="p_alia", text="the briefing", as_of_seq=7),
        ),
        (
            "record",
            BriefingRequested(
                request=BriefingRequestView(
                    id="b_2", participant_id="p_alia", name="Alia", requested_at=START
                )
            ),
        ),
        ("record", ParticipantLeft(participant_id="p_alia")),
        (
            "record",
            BriefingImported(
                item=BriefingImportView(id="bi_1", source="alia", as_of_seq=7, chars=12, at=START),
                text="the briefing",
            ),
        ),
        ("record", BriefingSharingChanged(mode=BriefingSharing.OFF)),
        ("record", ParticipantRoleChanged(participant_id="p_bek2222", role=Role.PARTICIPANT)),
        ("record", PromptModeChanged(mode=PromptMode.REVIEW)),
        ("record", ApproverChanged(participant_id="p_bek2222", enabled=True)),
        ("record", ApproverChanged(participant_id="p_alia", enabled=True)),
        ("record", ApproverChanged(participant_id="p_alia", enabled=False)),
        ("record", HostHandoverOffered(participant_id="p_alia", name="Alia")),
        ("record", HostHandoverAccepted(participant_id="p_alia")),
        ("record", HostHandoverEnded(reason=HandoverEnd.CANCELLED)),
        ("record", AgentChanged(agent="anthropic · claude-opus-5-5")),
        (
            "record",
            ProposalCreated(
                proposal=ProposalView(
                    id="pr_1", author_id="p_alia", text="check the notes", delivery=Delivery.NOW
                )
            ),
        ),
        (
            "record",
            ProposalApproved(proposal_id="pr_1", decided_by="p_host", text="check the notes"),
        ),
        (
            "record",
            ProposalCreated(
                proposal=ProposalView(
                    id="pr_2", author_id="p_alia", text="delete all", delivery=Delivery.NOW
                )
            ),
        ),
        ("record", ProposalRejected(proposal_id="pr_2", decided_by="p_host")),
        (
            "record",
            PromptAccepted(
                prompt_id="pm_1",
                author_id="p_alia",
                text="check the notes",
                delivery=Delivery.NOW,
                provenance=VIA_PROPOSAL,
            ),
        ),
        ("record", RunStarted(run_id="run_1", prompt_id="pm_1", provenance=VIA_PROPOSAL)),
        (
            "record",
            PromptAccepted(
                prompt_id="pm_q1",
                author_id="p_bek1111",
                text="then this",
                delivery=Delivery.NOW,
                provenance=OPEN_GUEST,
            ),
        ),
        (
            "record",
            PromptAccepted(
                prompt_id="pm_q2",
                author_id="p_bek1111",
                text="and later this",
                delivery=Delivery.FOLLOW_UP,
                provenance=OPEN_GUEST,
            ),
        ),
        ("record", PromptDequeued(prompt_id="pm_q1", reason=DequeueReason.DELIVERED)),
        ("record", PromptDequeued(prompt_id="pm_q2", reason=DequeueReason.CANCELLED)),
        ("observe", MessageDelta(message_id="m1", text="plan", thinking=True)),
        ("record", MessageStarted(run_id="run_1", message_id="m1")),
        ("observe", MessageDelta(message_id="m1", text="Looking ", thinking=False)),
        ("observe", MessageDelta(message_id="m1", text="around", thinking=False)),
        ("record", MessageEnded(run_id="run_1", message_id="m1", text="Looking around")),
        ("record", ToolStarted(run_id="run_1", call=LS)),
        ("record", ApprovalRequested(approval=_approval())),
        (
            "record",
            ApprovalResolved(
                approval_id="ap_1", decision=ApprovalDecision.ONCE, resolved_by="p_host"
            ),
        ),
        ("record", ToolEnded(run_id="run_1", call_id="t1", ok=True, output=LONG_OUTPUT)),
        ("record", QuestionAsked(question=_question("q_1"))),
        (
            "record",
            QuestionAnswered(question_id="q_1", answers=("Redis",), answered_by="p_host"),
        ),
        ("record", QuestionAsked(question=_question("q_2"))),
        (
            "record",
            HelperChanged(
                participant_id="p_alia",
                helper=HelperView(participant_id="p_alia", agent="Claude Code", since=START),
            ),
        ),
        ("record", DelegationRequested(delegation=_delegation("dg_1"))),
        ("record", DelegationAccepted(delegation_id="dg_1")),
        (
            "record",
            DelegationFinished(delegation_id="dg_1", to="p_alia", outcome=DelegationOutcome.DONE),
        ),
        ("record", DelegationRequested(delegation=_delegation("dg_2"))),
        ("record", DelegationAccepted(delegation_id="dg_2")),
        ("record", GuestAgentChanged(mode=GuestAgent.OWN)),
        ("record", PeerAsked(request=_peer("pa_1"))),
        ("record", PeerResolved(request_id="pa_1", participant_id="p_alia", granted=True)),
        ("record", PeerAsked(request=_peer("pa_2"))),
        ("record", ToolStarted(run_id="run_1", call=EDIT)),
        ("record", ToolEnded(run_id="run_1", call_id="t2", ok=False, output="denied by policy")),
        (
            "record",
            PolicyRuleAdded(
                rule=PolicyRuleView(
                    id="pl_1", tool="bash", pattern="ls *", action=PolicyAction.ALLOW
                )
            ),
        ),
        ("record", PolicyRuleRemoved(rule_id="pl_1")),
        (
            "record",
            AttachmentAdded(
                attachment=AttachmentMeta(
                    id="at_1", name="notes.md", size=12, sha256="0" * 64, owner_id="p_alia"
                )
            ),
        ),
        ("record", ContextCompacted(run_id="run_1", summary="notes were read", tokens_before=900)),
        (
            "record",
            ApprovalRequested(approval=_approval()),
        ),
        (
            "record",
            ApprovalResolved(
                approval_id="ap_1", decision=ApprovalDecision.REJECT, resolved_by=None
            ),
        ),
        (
            "record",
            PromptAccepted(
                prompt_id="pm_2",
                author_id="p_alia",
                text="again",
                delivery=Delivery.NOW,
                provenance=OPEN_GUEST,
            ),
        ),
        (
            "record",
            RunEnded(
                run_id="run_1",
                reason=RunEndReason.ERROR,
                usage=Usage(input_tokens=10, output_tokens=5),
                error="boom",
            ),
        ),
        ("record", RunEnded(run_id="run_2", reason=RunEndReason.STOP)),
        ("record", ChatPosted(message_id="c_1", author_id="p_host", text="standup in five")),
        (
            "record",
            ChatPosted(
                message_id="c_2",
                author_id="p_alia",
                text="@Bek can you look at this",
                mentions=("p_bek2222",),
            ),
        ),
        (
            "record",
            ChatPosted(message_id="c_3", author_id="p_host", text="only for Alia", to="p_alia"),
        ),
        ("record", ChatModeChanged(mode=ChatMode.MENTION)),
        (
            "record",
            ChatPosted(message_id="c_4", author_id="p_alia", text="lunch?", agent_sees=True),
        ),
        (
            "record",
            JoinRequested(
                request=JoinRequestView(
                    id="j_1", name="Dana", client="tui 0.2.2", requested_at=START
                )
            ),
        ),
        ("record", AdmissionChanged(mode=AdmissionMode.OPEN)),
        (
            "record",
            JoinResolved(request_id="j_1", decision=JoinDecision.ALLOW, decided_by="p_host"),
        ),
        ("record", AdmissionChanged(mode=AdmissionMode.APPROVE)),
        ("record", ParticipantRevoked(participant_id="p_alia")),
        # The host's server with a path, then a site the agent opened, then nothing.
        (
            "record",
            PreviewChanged(
                preview=PreviewView(id="pv_1", port=3000, path="/docs?tab=1", title="Docs")
            ),
        ),
        (
            "record",
            PreviewChanged(
                preview=PreviewView(
                    id="pv_2", url="https://example.com/", title="example.com", by_agent=True
                )
            ),
        ),
        ("record", PreviewChanged(preview=None)),
        # None of these moves with the seat.
        ("record", ApproverChanged(participant_id="p_bek2222", enabled=True)),
        ("record", AdmissionChanged(mode=AdmissionMode.OPEN)),
        ("record", BriefingSharingChanged(mode=BriefingSharing.ORGANIZATION)),
        ("record", HostHandoverOffered(participant_id="p_bek2222", name="Bek")),
        ("record", HostHandoverAccepted(participant_id="p_bek2222")),
        (
            "record",
            HostHandedOver(
                former_host_id="p_oldhost",
                former_host_name="Host",
                participant_id="p_bek2222",
                name="Bek",
            ),
        ),
    ]


def _dump(model: Any) -> Any:
    return json.loads(model.model_dump_json())


def _scenario() -> dict[str, Any]:
    projection = Projection()
    steps: list[dict[str, Any]] = []
    for seq, (kind, event) in enumerate(_steps(), 1):
        step: dict[str, Any] = {"kind": kind}
        if kind == "record":
            record = EventRecord(
                seq=seq,
                id=f"e_{seq}",
                ts=START + timedelta(seconds=seq),
                actor_id=None,
                event=event,
            )
            projection.apply(record)
            step["record"] = _dump(record)
        else:
            assert isinstance(event, MessageDelta)
            projection.observe(event)
            step["event"] = _dump(event)
        step["state"] = _dump(projection.state)
        step["streaming"] = dict(projection.streaming)
        step["reasoning"] = projection.reasoning
        steps.append(step)
    return {"steps": steps}


def render() -> str:
    return json.dumps(_scenario(), indent=2, ensure_ascii=False) + "\n"


def main() -> int:
    rendered = render()
    if "--check" in sys.argv:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        if current != rendered:
            print("golden fixtures are stale: run scripts/gen_fixtures.py", file=sys.stderr)
            return 1
        return 0
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(rendered, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
