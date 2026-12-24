"""A participant the host trusts: their own runs go as in danger mode, for this session only."""

from datetime import UTC, datetime

from plural.core.policy.engine import PLAN_MODE, Policy, ToolInvocation, evaluate
from plural.core.policy.rules import PolicyAction, RuleSet
from plural.core.provenance import direct, from_inbox, from_proposal, merge
from plural.core.roles import can
from plural.core.state import reduce
from plural.protocol.commands import TrustedSet
from plural.protocol.events import (
    EventRecord,
    ParticipantLeft,
    ParticipantRevoked,
    ParticipantRoleChanged,
    TrustedChanged,
)
from plural.protocol.models import (
    HOST_PARTICIPANT_ID,
    Participant,
    PermissionMode,
    Role,
    SessionState,
    ToolRisk,
)

TS = datetime(2026, 12, 10, tzinfo=UTC)
VLAD = direct("p_vlad", Role.PARTICIPANT)
BEK = direct("p_bek", Role.PARTICIPANT)
TRUSTS_VLAD = Policy(trusted=frozenset({"p_vlad"}))


def bash(command: str) -> ToolInvocation:
    return ToolInvocation(name="bash", risk=ToolRisk.EXEC, subject=command)


def write(path: str) -> ToolInvocation:
    return ToolInvocation(name="edit", risk=ToolRisk.WRITE, subject=path)


def test_a_trusted_participant_writes_and_runs_unasked() -> None:
    for call in (bash("pytest -q"), bash("make build && make test"), write("src/app.py")):
        decision = evaluate(TRUSTS_VLAD, call, VLAD)
        assert decision.action is PolicyAction.ALLOW, call
        assert decision.reason == "trusted participant"


def test_others_still_ask() -> None:
    assert evaluate(TRUSTS_VLAD, bash("pytest"), BEK).action is PolicyAction.ASK
    assert evaluate(Policy(), bash("pytest"), VLAD).action is PolicyAction.ASK


def test_a_trusted_proposal_counts_too() -> None:
    proposal = from_proposal("p_vlad", Role.PARTICIPANT)
    assert evaluate(TRUSTS_VLAD, bash("pytest"), proposal).action is PolicyAction.ALLOW


def test_deny_rules_and_plan_mode_hold_for_the_trusted() -> None:
    assert evaluate(TRUSTS_VLAD, bash("rm -rf /"), VLAD).action is PolicyAction.DENY
    env = ToolInvocation(name="read", risk=ToolRisk.READ, subject="app/.env")
    assert evaluate(TRUSTS_VLAD, env, VLAD).action is PolicyAction.DENY
    rules = RuleSet.from_mapping({"bash": {"git push*": "deny"}})
    denied = TRUSTS_VLAD.model_copy(update={"rules": rules})
    assert evaluate(denied, bash("git push"), VLAD).action is PolicyAction.DENY
    plan = TRUSTS_VLAD.with_mode(PermissionMode.PLAN)
    decision = evaluate(plan, write("a.py"), VLAD)
    assert (decision.action, decision.reason) == (PolicyAction.DENY, PLAN_MODE)


def test_a_colleagues_inbox_item_is_never_trusted() -> None:
    item = from_inbox("p_vlad", Role.PARTICIPANT)
    assert evaluate(TRUSTS_VLAD, bash("pytest"), item).action is PolicyAction.ASK
    joined = merge(VLAD, from_inbox("p_inbox_a", Role.PARTICIPANT))
    assert evaluate(TRUSTS_VLAD, bash("pytest"), joined).action is PolicyAction.ASK


def test_a_run_another_guest_joined_asks_again() -> None:
    joined = merge(VLAD, BEK)
    assert joined.mixed
    assert evaluate(TRUSTS_VLAD, bash("pytest"), joined).action is PolicyAction.ASK
    # The host joining, or Vlad again, keeps it his.
    assert not merge(VLAD, direct(HOST_PARTICIPANT_ID, Role.HOST)).mixed
    assert not merge(VLAD, VLAD).mixed
    assert merge(merge(VLAD, BEK), VLAD).mixed


def test_only_the_host_trusts() -> None:
    command = TrustedSet(participant_id="p_vlad", enabled=True)
    assert can(Role.HOST, command)
    assert not can(Role.PARTICIPANT, command)
    assert not can(Role.VIEWER, command)


def room() -> SessionState:
    people = {
        HOST_PARTICIPANT_ID: Participant(
            id=HOST_PARTICIPANT_ID, name="Host", role=Role.HOST, connected=True
        ),
        "p_vlad": Participant(id="p_vlad", name="Vlad", role=Role.PARTICIPANT, connected=True),
        "p_bek": Participant(id="p_bek", name="Bek", role=Role.PARTICIPANT, connected=True),
    }
    return SessionState(participants=people)


def fold(state: SessionState, *events: object) -> SessionState:
    for seq, event in enumerate(events, start=state.last_seq + 1):
        record = EventRecord(seq=seq, id=f"e{seq}", ts=TS, actor_id=None, event=event)  # type: ignore[arg-type]
        state = reduce(state, record)
    return state


def trusting(*people: str) -> SessionState:
    return fold(room(), *(TrustedChanged(participant_id=p, enabled=True) for p in people))


def test_trust_is_given_once_and_taken_back() -> None:
    state = fold(trusting("p_vlad"), TrustedChanged(participant_id="p_vlad", enabled=True))
    assert state.trusted == ("p_vlad",)
    assert fold(state, TrustedChanged(participant_id="p_vlad", enabled=False)).trusted == ()


def test_trust_ends_when_they_leave_lose_write_or_are_revoked() -> None:
    assert fold(trusting("p_vlad"), ParticipantLeft(participant_id="p_vlad")).trusted == ()
    lost = ParticipantRoleChanged(participant_id="p_vlad", role=Role.VIEWER)
    assert fold(trusting("p_vlad", "p_bek"), lost).trusted == ("p_bek",)
    assert fold(trusting("p_vlad"), ParticipantRevoked(participant_id="p_vlad")).trusted == ()


def web(name: str, subject: str) -> ToolInvocation:
    return ToolInvocation(name=name, risk=ToolRisk.READ, subject=subject)


FETCH = web("web_fetch", "https://github.com/wazuh/wazuh")
SEARCH = web("web_search", "open source edr")


def test_a_trusted_participant_reads_the_web_unasked() -> None:
    for call in (FETCH, SEARCH):
        for mode in (PermissionMode.DEFAULT, PermissionMode.AUTO):
            policy = TRUSTS_VLAD.with_mode(mode)
            assert evaluate(policy, call, VLAD).action is PolicyAction.ALLOW, mode
            assert evaluate(policy, call, BEK).action is PolicyAction.ASK, mode
            assert evaluate(policy, call, merge(VLAD, BEK)).action is PolicyAction.ASK, mode
            item = from_inbox("p_vlad", Role.PARTICIPANT)
            assert evaluate(policy, call, item).action is PolicyAction.ASK, mode
        boxed = TRUSTS_VLAD.with_mode(PermissionMode.SANDBOX)
        assert evaluate(boxed, call, VLAD).action is PolicyAction.ASK
