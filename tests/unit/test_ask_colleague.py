"""`ask_colleague`: what the agent may put in a colleague's inbox, and who it finds (ADR 0026)."""

import pytest
from pydantic import ValidationError

from plural.agent.tools.extra.colleagues import (
    ASK_COLLEAGUE_TOOL,
    AskColleagueTool,
    Kind,
    NotSent,
)
from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.policy.rules import PolicyAction
from plural.core.provenance import direct
from plural.host.colleagues import HubColleagues
from plural.host.hub import HubRefused
from plural.protocol.models import Role, ToolRisk


class Desk:
    def __init__(self, fail: str | None = None) -> None:
        self.sent: list[tuple[str, Kind, str, str | None]] = []
        self._fail = fail

    async def send(self, person: str, kind: Kind, text: str, room: str | None) -> str:
        if self._fail:
            raise NotSent(self._fail)
        self.sent.append((person, kind, text, room))
        return person.title()


def test_the_host_is_asked_before_anything_is_sent() -> None:
    tool = AskColleagueTool(Desk())
    call = tool.prepare({"person": "aigerim", "text": "how does the account handler work?"})
    assert call.risk is ToolRisk.EXEC
    assert call.subject.startswith("aigerim (ask): how does")

    invocation = ToolInvocation(name=ASK_COLLEAGUE_TOOL, risk=call.risk, subject=call.subject)
    host = direct("p_host", Role.HOST)
    assert evaluate(Policy(), invocation, host).action is PolicyAction.ASK


async def test_it_sends_and_says_there_is_no_answer_to_wait_for() -> None:
    desk = Desk()
    tool = AskColleagueTool(desk, room="r_1")
    call = tool.prepare({"person": "aigerim", "kind": "task", "text": "fix the handler"})
    result = await call.execute(None)  # type: ignore[arg-type]
    assert desk.sent == [("aigerim", "task", "fix the handler", "r_1")]
    assert "Aigerim" in result.content
    assert "no answer to wait for" in result.content


def test_a_kind_it_does_not_know_is_refused() -> None:
    tool = AskColleagueTool(Desk())
    for bad in ({"person": "a", "kind": "order", "text": "x"}, {"person": "a", "text": ""}):
        with pytest.raises(ValidationError):
            tool.prepare(bad)


class Hub:
    """Two organizations the account is in, as the hub answers `forward`."""

    def __init__(self, same_name: bool = False) -> None:
        self.posted: list[tuple[str, bytes]] = []
        self.same_name = same_name
        self.refuse: HubRefused | None = None

    @staticmethod
    def member(account: str, name: str, org: str) -> dict[str, object]:
        return {
            "organization_id": org,
            "account_id": account,
            "name": name,
            "role": "member",
            "billing_role": "guest",
            "seat_status": "none",
            "joined_at": "2026-12-06T00:00:00Z",
        }

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
    ) -> bytes:
        import json

        if method == "POST":
            if self.refuse:
                raise self.refuse
            assert idempotency_key is not None
            self.posted.append((path, data))
            return b"{}"
        if path == "/v1/orgs":
            org: dict[str, object] = {
                "id": "org_1",
                "name": "Acme",
                "plan": "team_free",
                "entitlements": {},
                "created_at": "2026-12-06T00:00:00Z",
            }
            me = self.member("acc_me", "Vlad", "org_1")
            return json.dumps({"items": [{"organization": org, "me": me}]}).encode()
        people = [self.member("acc_me", "Vlad", "org_1"), self.member("acc_a", "Aigerim", "org_1")]
        if self.same_name:
            people.append(self.member("acc_b", "Aigerim", "org_1"))
        return json.dumps({"items": people}).encode()


async def test_it_finds_the_colleague_and_posts_one_item_in_their_organization() -> None:
    hub = Hub()
    name = await HubColleagues(hub).send("@aigerim", "ask", "look at the handler", "r_9")  # type: ignore[arg-type]
    assert name == "Aigerim"
    ((path, body),) = hub.posted
    assert path == "/v1/inbox/items"
    assert b'"to_account":"acc_a"' in body
    assert b'"organization_id":"org_1"' in body
    assert b'"from_room":"r_9"' in body
    assert b"from_account" not in body


async def test_it_does_not_guess_and_never_writes_to_the_sender() -> None:
    for person, same_name, why in (
        ("nobody", False, "nobody in your organizations"),
        ("Vlad", False, "nobody in your organizations"),
        ("Aigerim", True, "more than one person"),
    ):
        hub = Hub(same_name)
        with pytest.raises(NotSent, match=why):
            await HubColleagues(hub).send(person, "ask", "hi", None)  # type: ignore[arg-type]
        assert hub.posted == []


async def test_the_hubs_refusal_reaches_the_agent() -> None:
    hub = Hub()
    hub.refuse = HubRefused(429, "open_limit", "too many open")
    with pytest.raises(NotSent, match="too many open"):
        await HubColleagues(hub).send("aigerim", "ask", "hi", None)  # type: ignore[arg-type]
