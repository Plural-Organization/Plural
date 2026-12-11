# pyright: reportPrivateUsage=false
"""Plural in the chat on the public fake (plan stage 4.1, ADR 0033): mentioned in a channel or a
topic, it reads the thread and the team's context, may call the channel's connectors, and answers
in the same place, naming what it rests on."""

import asyncio
import json
import time
from collections.abc import AsyncIterator
from typing import Any, cast

from starlette.applications import Starlette
from tests.integration.test_fake_hub_connectors import Searchable, add, searchable, upstream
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
    assert {tool.name for tool in first.tools} == {
        "context_search",
        "read_context",
        "search_chat",
        "list_rooms",
        "ask_session",
        "ask_user",
    }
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


def test_plural_asks_an_open_session_and_answers_once_it_replies() -> None:
    hub, _, channel, room = team()
    hub.send("a_own", "PATCH", room, {"title": "Auth rewrite"}, machine="m_own")
    script = Script(
        uses("list_rooms"),
        uses("ask_session", room="r_one", question="Where is auth at?"),
        says("I asked the session “Auth rewrite”; I'll be back."),
        says("Auth is half done: the token refresh is merged."),
    )
    thinks(hub, script)
    where = f"/v1/channels/{channel}/messages"
    question = ask(hub, where, "@Plural what's up with auth?", who="a_mem")
    first = answer(hub, where)
    assert first["body"] == "I asked the session “Auth rewrite”; I'll be back."
    assert [(g["kind"], g["id"]) for g in first["grounds"]] == [("room", "r_one")]
    listed = script.asked[1].messages[-1].content
    assert '"id": "r_one"' in listed
    assert '"open": true' in listed

    # Only the room's host takes its questions.
    questions = f"{room}/questions"
    assert hub.send("a_mem", "GET", questions).status_code == 403
    pending = hub.send("a_own", "GET", questions, machine="m_own").json()["items"]
    assert [(q["text"], q["asked_by"], q["open"]) for q in pending] == [
        ("Where is auth at?", "a_mem", True)
    ]
    reply = {"text": "Token refresh merged, logout left."}
    done = hub.send(
        "a_own", "POST", f"{questions}/{pending[0]['id']}/answer", reply, machine="m_own"
    )
    assert done.json()["status"] == "answered"
    assert hub.send("a_own", "GET", questions, machine="m_own").json()["items"] == []

    bodies: list[Any] = []
    for _ in range(100):
        bodies = [
            m
            for m in hub.send("a_mem", "GET", where).json()["items"]
            if m["author_account_id"] == PLURAL_ACCOUNT
        ]
        if len(bodies) == 2:
            break
        time.sleep(0.02)
    last: dict[str, Any] = bodies[-1]
    assert last["body"] == "Auth is half done: the token refresh is merged."
    assert last["reply_to"] == question["id"]
    assert ("room", "r_one") in [(g["kind"], g["id"]) for g in last["grounds"]]
    assert "Token refresh merged, logout left." in script.asked[-1].messages[0].content


def test_plural_asks_a_person_in_the_thread_and_goes_on_with_their_reply() -> None:
    hub, org, channel, _ = team()
    member = hub.send("a_own", "GET", f"/v1/orgs/{org}/members").json()["items"]
    name = next(m["name"] for m in member if m["account_id"] == "a_mem")
    script = Script(
        uses("ask_user", person=name, question="did you deploy today?"),
        says(f"I asked {name}."),
        says("Yes, they deployed at noon."),
    )
    thinks(hub, script)
    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural did anyone deploy today?")
    first = answer(hub, where)
    asked = next(
        m
        for m in hub.send("a_own", "GET", where).json()["items"]
        if m["author_account_id"] == PLURAL_ACCOUNT and m["mentions"] == ["a_mem"]
    )
    assert asked["body"] == f"@{name} did you deploy today?"
    assert first["body"] == f"I asked {name}."

    # Someone else's reply does not count; theirs does.
    hub.send("a_own", "POST", where, {"body": "not me", "reply_to": asked["id"]})
    hub.send("a_mem", "POST", where, {"body": "yes, at noon", "reply_to": asked["id"]})
    said: list[str] = []
    for _ in range(100):
        said = [
            m["body"]
            for m in hub.send("a_own", "GET", where).json()["items"]
            if m["author_account_id"] == PLURAL_ACCOUNT
        ]
        if "Yes, they deployed at noon." in said:
            break
        time.sleep(0.02)
    assert said[-1] == "Yes, they deployed at noon."
    assert "yes, at noon" in script.asked[-1].messages[0].content


def test_a_private_session_is_asked_through_its_owner() -> None:
    hub, _, channel, room = team()
    hub.send("a_own", "PATCH", room, {"visibility": "private"}, machine="m_own")
    script = Script(uses("ask_session", room="r_one", question="status?"), says("ok"))
    thinks(hub, script)
    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural status of r_one?", who="a_mem")
    answer(hub, where)
    refused = script.asked[1].messages[-1]
    assert refused.is_error
    assert "ask its owner" in refused.content
    assert hub.send("a_own", "GET", f"{room}/questions", machine="m_own").json()["items"] == []


def test_a_plain_message_from_the_asked_person_counts_as_the_answer() -> None:
    hub, org, channel, _ = team()
    member = hub.send("a_own", "GET", f"/v1/orgs/{org}/members").json()["items"]
    name = next(m["name"] for m in member if m["account_id"] == "a_mem")
    script = Script(
        uses("ask_user", person=name, question="deployed?"),
        says(f"I asked {name}."),
        says("They deployed."),
    )
    thinks(hub, script)
    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural did we deploy?")
    answer(hub, where)
    hub.send("a_mem", "POST", where, {"body": "yep, at noon"})
    for _ in range(100):
        if not script.turns:
            break
        time.sleep(0.02)
    assert "yep, at noon" in script.asked[-1].messages[0].content


def test_plural_stops_waiting_for_a_silent_session() -> None:
    hub, _, channel, room = team()
    script = Script(
        uses("ask_session", room="r_one", question="status?"),
        says("I asked; back soon."),
        says("The session did not answer; here is what I know."),
    )
    thinks(hub, script)
    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural status?", who="a_mem")
    answer(hub, where)
    plural = fake(hub).assistant
    [question] = list(plural.questions)

    async def time_runs_out() -> None:
        # The test client's loop is gone between requests; the timer's end is played here.
        plural._session_silent(question)
        loop = asyncio.get_running_loop()
        await asyncio.gather(*[t for t in plural.running if t.get_loop() is loop])

    asyncio.run(time_runs_out())
    assert "did not answer within" in script.asked[-1].messages[0].content
    assert plural.questions[question].status == "expired"
    # The host no longer sees it, so the owner's card goes away.
    assert hub.send("a_own", "GET", f"{room}/questions", machine="m_own").json()["items"] == []


def test_plural_in_the_chat_searches_the_channels_services_with_the_pages() -> None:
    hub, org, channel, _ = team()
    service = Searchable()
    fake(hub).connectors.upstream = service
    searchable(hub, "a_own", org, channel, "slack", tool="find")
    # A personal one is never asked, whoever mentions Plural.
    mine = add(hub, "a_mem", org, "linear", personal=True).json()
    hub.send("a_mem", "PATCH", f"/v1/connectors/{mine['id']}", {"search": {"tool": "find"}})
    script = Script(uses("context_search", query="deploy"), says("Slack has it."))
    thinks(hub, script)

    where = f"/v1/channels/{channel}/messages"
    ask(hub, where, "@Plural when is the deploy freeze?", who="a_mem")
    reply = answer(hub, where)

    assert "can be searched (Slack)" in script.asked[0].system
    found = json.loads(script.asked[1].messages[-1].content)
    assert found["pages"] == []
    assert [(hit["service"], hit["title"], hit["link"]) for hit in found["services"]] == [
        ("Slack", "slack on deploy", "https://slack.example/1"),
        ("Slack", "slack second", "https://slack.example/2"),
    ]
    assert [url for url, _, _ in service.seen] == ["https://slack.example/mcp"]
    assert [(g["kind"], g["label"]) for g in reply["grounds"]] == [("connector", "Slack · search")]
    log = hub.send("a_own", "GET", f"/v1/orgs/{org}/connector-calls").json()["items"]
    assert [(r["connector"], r["room_id"], r["account_id"]) for r in log] == [
        ("slack", None, "a_mem")
    ]
