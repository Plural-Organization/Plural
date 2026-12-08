"""Plural asks a room's agent through the room's host (plan stage 4.2, ADR 0032): the question
waits for the owner, the agent answers, and Plural goes on in the chat with that answer."""

import asyncio
from pathlib import Path
from typing import Any, cast

import httpx
from tests.doubles import FakeProvider, reply
from tests.e2e.support import CLIENT, Watcher, free_port
from tests.integration.test_fake_hub_assistant import Script
from tests.integration.test_hub_host import OWNER, serving

from plural.agent.providers.base import LLMProvider, TextDelta, ToolCallReady, ToolCallRequest
from plural.client.reconnect import JoinLink, SessionClient
from plural.fake_hub.app import FakeHub
from plural.fake_hub.local import link_computer as sign_in
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.protocol.commands import PeerDecide
from plural.protocol.events import PeerAsked, PromptAccepted, SessionWelcome
from plural.protocol.hub import PLURAL_ACCOUNT, OrgAssistant

ROOM = "r_01M8YEAQSYHQS4KYQ2K3GJBY5T"


async def plural_said(web: httpx.AsyncClient, hub: Any) -> list[dict[str, Any]]:
    # Over the network: the hub's loop keeps running Plural between requests.
    reply = await web.get(f"{hub.url}/v1/channels/{hub.channel}/messages", headers=OWNER)
    return [m for m in reply.json()["items"] if m["author_account_id"] == PLURAL_ACCOUNT]


async def test_plural_asks_a_session_its_owner_lets_it_and_the_answer_comes_back(
    tmp_path: Path,
) -> None:
    with serving() as hub:
        sign_in(tmp_path / "data", hub.url)
        script = Script(
            (
                ToolCallReady(
                    call=ToolCallRequest(
                        id="a",
                        name="ask_session",
                        args={"room": ROOM, "question": "Is the login fix merged?"},
                    )
                ),
            ),
            (TextDelta(text="I asked the session “Fix login”."),),
            (TextDelta(text="Yes: the login fix is merged."),),
        )

        def brain(settings: OrgAssistant, key: str | None) -> LLMProvider | None:
            return script

        cast("FakeHub", hub.app.state.hub).assistant.brain = brain
        workspace = tmp_path / "project"
        workspace.mkdir()
        settings = HostSettings(
            workspace=workspace,
            data_dir=tmp_path / "data",
            room=ROOM,
            port=free_port(),
            provider="fake",
            channel=hub.channel,
            title="Fix login",
        )
        host = await build_host(settings, provider=FakeProvider([reply("Merged this morning.")]))
        # Shown in the channel, as the command line does before it serves.
        assert host.shown is not None
        assert await host.shown.step() is None
        serving_task = asyncio.create_task(host.serve())
        owner = Watcher(SessionClient(JoinLink.parse(host.host_link), name="Dev", client=CLIENT))
        web = httpx.AsyncClient(timeout=10)
        try:
            await owner.next(SessionWelcome)
            sent = await web.post(
                f"{hub.url}/v1/channels/{hub.channel}/messages",
                headers={**OWNER, "idempotency-key": "ask-plural"},
                json={"body": "@Plural is login fixed?", "mentions": [PLURAL_ACCOUNT]},
            )
            assert sent.status_code == 201

            # The room is open but takes the team's asks only once its owner says so.
            asked = await owner.next(PeerAsked, timeout=20)
            assert asked.request.text == "Is the login fix merged?"
            assert asked.request.name.startswith("Plural · ")
            await owner.client.send(PeerDecide(request_id=asked.request.id, allow=True))
            prompt = await owner.next(PromptAccepted)
            assert "Is the login fix merged?" in prompt.text

            async with asyncio.timeout(20):
                while len(await plural_said(web, hub)) < 2:
                    await asyncio.sleep(0.05)
            first, last = await plural_said(web, hub)
            assert first["body"] == "I asked the session “Fix login”."
            assert last["body"] == "Yes: the login fix is merged."
            assert "Merged this morning." in script.asked[-1].messages[0].content
            assert last["reply_to"] == sent.json()["id"]
        finally:
            await web.aclose()
            await owner.stop()
            serving_task.cancel()
            await asyncio.gather(serving_task, return_exceptions=True)
