"""Plural in the chat on the public fake (plan stage 4.1, ADR 0032): mentioned in a channel or a
topic, it reads the thread and the team's context, may call the channel's connectors, and answers
in the same place, naming what it rests on."""

import asyncio
import time
from collections.abc import AsyncIterator
from typing import Any, cast

from starlette.applications import Starlette
from tests.integration.test_fake_hub_connectors import add, upstream
from tests.integration.test_fake_hub_orgs import Hub, code
from tests.integration.test_fake_hub_passes import team

from plural.agent.providers.base import (
    LlmEvent,
    LLMProvider,
    LlmRequest,
    TextDelta,
    ToolCallReady,
    ToolCallRequest,
)
from plural.fake_hub.app import FakeHub
from plural.protocol.hub import PLURAL_ACCOUNT, OrgAssistant


class Script:
    """A model that plays its turns in order and keeps what it was asked."""

    def __init__(self, *turns: tuple[LlmEvent, ...]) -> None:
        self.turns = list(turns)
        self.asked: list[LlmRequest] = []

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        self.asked.append(request)
        for event in self.turns.pop(0):
            yield event


def says(text: str) -> tuple[LlmEvent, ...]:
    return (TextDelta(text=text),)


def uses(name: str, **args: Any) -> tuple[LlmEvent, ...]:
    return (ToolCallReady(call=ToolCallRequest(id=f"c_{name}", name=name, args=args)),)


def fake(hub: Hub) -> FakeHub:
    return cast("FakeHub", cast("Starlette", hub.client.app).state.hub)


def thinks(hub: Hub, script: Script | None) -> None:
    def brain(settings: OrgAssistant, key: str | None) -> LLMProvider | None:
        return script

    fake(hub).assistant.brain = brain


def answer(hub: Hub, path: str, who: str = "a_own") -> Any:
    for _ in range(100):
        found = [
            m
            for m in hub.send(who, "GET", path).json()["items"]
            if m["author_account_id"] == PLURAL_ACCOUNT
        ]
        if found:
            return found[-1]
        time.sleep(0.02)
    raise AssertionError("Plural did not answer")


def ask(hub: Hub, path: str, body: str, who: str = "a_own") -> Any:
    sent = hub.send(who, "POST", path, {"body": body, "mentions": [PLURAL_ACCOUNT]})
    assert sent.status_code == 201
    return sent.json()


def test_plural_answers_in_the_topic_from_the_thread_and_the_context() -> None:
    hub, org, channel, _ = team()
    pinned = hub.send(
        "a_own", "POST", f"/v1/orgs/{org}/context", {"title": "Stack", "body": "We run on Fly."}
    ).json()
    hub.send("a_own", "PATCH", f"/v1/context/{pinned['id']}", {"pinned": True})
    deploy = hub.send(
        "a_own",
        "POST",
        f"/v1/channels/{channel}/context",
        {"title": "Deploy", "body": "Run make ship, then check /health."},
    ).json()
    said = hub.send("a_mem", "POST", f"/v1/channels/{channel}/messages", {"body": "ship is red"})
    topic = hub.send(
        "a_own",
        "POST",
        f"/v1/channels/{channel}/topics",
        {"title": "Release", "from_message": said.json()["id"], "body": "looking"},
    ).json()
    script = Script(
        uses("context_search", query="deploy"),
        says(f"Run make ship [c:{deploy['id']}]; Aigerim saw it red [m:{said.json()['id']}]."),
    )
    thinks(hub, script)

    where = f"/v1/topics/{topic['id']}/messages"
    question = ask(hub, where, "@Plural how do we deploy?")
    reply = answer(hub, where)

    assert reply["reply_to"] == question["id"]
    assert reply["topic_id"] == topic["id"]
    assert reply["body"] == "Run make ship; Aigerim saw it red."
    assert [(g["kind"], g["id"]) for g in reply["grounds"]] == [
        ("context", deploy["id"]),
        ("message", said.json()["id"]),
    ]
    first = script.asked[0]
    assert "We run on Fly." in first.system
    assert said.json()["id"] in first.messages[0].content
    assert {tool.name for tool in first.tools} == {"context_search", "read_context"}
    found = script.asked[1].messages[-1]
    assert found.role == "tool"
    assert deploy["id"] in found.content


def test_plural_uses_the_channel_connectors_for_who_asked() -> None:
    hub, org, channel, _ = team()
    service = upstream(hub)
    tracker = add(hub, "a_own", org, "tracker").json()
    hub.send("a_own", "PUT", f"/v1/channels/{channel}/connectors/{tracker['id']}")
    script = Script(uses("tracker__tracker_read", q="auth"), says("Two auth bugs are open."))
    thinks(hub, script)

    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural what's open on auth?", who="a_mem")
    reply = answer(hub, where)

    assert reply["body"] == "Two auth bugs are open."
    assert [(g["kind"], g["id"]) for g in reply["grounds"]] == [("connector", tracker["id"])]
    assert service.seen == [("https://tracker.example/mcp", "secret-tracker-a_own", "tracker_read")]
    log = hub.send("a_own", "GET", f"/v1/orgs/{org}/connector-calls").json()["items"]
    assert [(r["room_id"], r["account_id"]) for r in log] == [(None, "a_mem")]


def test_owners_set_plural_up_and_the_key_is_never_read_back() -> None:
    hub, org, channel, _ = team()
    path = f"/v1/orgs/{org}/assistant"
    assert code(hub.send("a_mem", "PATCH", path, {"enabled": False})) == "forbidden"
    made = hub.send("a_own", "PATCH", path, {"provider": "anthropic", "api_key": "sk-secret"})
    assert made.json()["has_key"] is True
    assert "sk-secret" not in hub.send("a_mem", "GET", path).text

    # Without a model it says how to set it up.
    thinks(hub, None)
    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural hi")
    assert "model key" in answer(hub, where)["body"]

    # Turned off, it stays quiet.
    hub.send("a_own", "PATCH", path, {"enabled": False})
    thinks(hub, Script(says("should not be said")))
    ask(hub, where, "@Plural again")
    time.sleep(0.1)
    bodies = [m["body"] for m in hub.send("a_own", "GET", where).json()["items"]]
    assert "should not be said" not in bodies
