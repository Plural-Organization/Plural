import asyncio
from pathlib import Path

import pytest
from pydantic import JsonValue

from plural.client.connection import CommandRejected
from plural.protocol.commands import ApprovalRespond, PreviewOpen, PreviewSet, PromptSubmit
from plural.protocol.events import (
    ApprovalRequested,
    PreviewChanged,
    PreviewOpened,
    RunEnded,
    ToolEnded,
)
from plural.protocol.models import ApprovalDecision
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import running_session
from tests.e2e.test_preview import app_server, request


async def test_the_agent_opens_the_hosts_server_and_guests_get_it_through_the_relay(
    tmp_path: Path,
) -> None:
    seen: list[bytes] = []
    async with app_server(seen) as port:
        provider = FakeProvider(
            [
                use_tool("preview", "c1", url=f"http://localhost:{port}/docs?tab=1"),
                reply("It is open."),
            ]
        )
        async with running_session(tmp_path, relayed=True, provider=provider) as session:
            assert session.relay is not None
            owner = await session.owner()
            guest = await session.guest("Alia")
            await owner.client.send(PromptSubmit(text="show the docs page"))
            # A server on this computer is allowed like a file read: nobody is asked.
            preview = (await guest.next(PreviewChanged)).preview
            assert preview is not None
            assert (preview.port, preview.path, preview.url) == (port, "/docs?tab=1", None)
            assert preview.by_agent
            assert preview.title == f"localhost:{port}/docs?tab=1"
            ended = await owner.next(ToolEnded)
            assert ended.ok
            assert f"http://localhost:{port}/docs?tab=1" in ended.output
            assert "relay" in ended.output
            await owner.next(RunEnded)
            assert not any(isinstance(event, ApprovalRequested) for event in owner.events)

            # The guest's own link keeps the path, and the relay brings the page from the host.
            await guest.client.send(PreviewOpen(preview_id=preview.id))
            link = (await guest.next(PreviewOpened)).path
            assert link.startswith(f"p/{session.host.room}/")
            assert link.endswith("/docs?tab=1")
            status, _, body = await asyncio.to_thread(
                request, session.relay.port, "GET", "/" + link, {"Sec-Fetch-Dest": "iframe"}
            )
            assert status == 200
            assert b"<button>go</button>" in body
            assert seen[-1].startswith(b"GET /docs?tab=1 HTTP/1.1")


async def test_a_site_the_agent_opens_waits_for_the_host_and_is_never_proxied(
    tmp_path: Path,
) -> None:
    provider = FakeProvider(
        [use_tool("preview", "c1", url="https://example.com/pricing", title="Pricing"), reply("ok")]
    )
    async with running_session(tmp_path, relayed=True, provider=provider) as session:
        assert session.relay is not None
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PromptSubmit(text="open example.com for everyone"))
        approval = (await owner.next(ApprovalRequested)).approval
        assert (approval.call.name, approval.call.subject) == (
            "preview",
            "https://example.com/pricing",
        )
        assert not any(isinstance(event, PreviewChanged) for event in guest.events)
        await owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.ONCE)
        )
        preview = (await guest.next(PreviewChanged)).preview
        assert preview is not None
        assert (preview.url, preview.port, preview.title, preview.by_agent) == (
            "https://example.com/pricing",
            None,
            "Pricing",
            True,
        )
        ended = await owner.next(ToolEnded)
        assert ended.ok
        assert "https://example.com/pricing" in ended.output
        assert "do not fetch it" in ended.output

        # A guest gets exactly that address; no link on the relay is handed out for it.
        await guest.client.send(PreviewOpen(preview_id=preview.id))
        assert (await guest.next(PreviewOpened)).path == "https://example.com/pricing"
        status, _, _ = await asyncio.to_thread(
            request,
            session.relay.port,
            "GET",
            f"/p/{session.host.room}/{'a' * 32}/",
            {"Sec-Fetch-Dest": "iframe"},
        )
        assert status == 404


async def test_a_refused_site_leaves_the_preview_as_it_was(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("preview", "c1", url="https://example.com"), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="open it"))
        approval = (await owner.next(ApprovalRequested)).approval
        await owner.client.send(
            ApprovalRespond(approval_id=approval.id, decision=ApprovalDecision.REJECT)
        )
        assert not (await owner.next(ToolEnded)).ok
        await owner.next(RunEnded)
        assert session.host.actor.state.preview is None


@pytest.mark.parametrize(
    "args",
    [
        {"url": "javascript:alert(1)"},
        {"url": "data:text/html,<h1>hi</h1>"},
        {"url": "file:///etc/passwd"},
        {"url": "https://user:secret@example.com/"},
        {"url": "https://localhost:3000/"},
        {"url": "https://example.com/" + "a" * 2048},
        {"url": "https://example.com", "port": 3000},
        {},
    ],
)
async def test_the_agent_cannot_open_other_schemes(
    tmp_path: Path, args: dict[str, JsonValue]
) -> None:
    provider = FakeProvider([use_tool("preview", "c1", **args), reply("ok")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="open it"))
        ended = await owner.next(ToolEnded)
        assert not ended.ok
        await owner.next(RunEnded)
        assert not any(isinstance(event, ApprovalRequested) for event in owner.events)
        assert session.host.actor.state.preview is None


async def test_the_host_shares_a_site_or_a_local_address(tmp_path: Path) -> None:
    async with running_session(tmp_path, relayed=False, provider=FakeProvider([])) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(PreviewSet(url="http://127.0.0.1:5173/app/"))
        preview = (await guest.next(PreviewChanged)).preview
        assert preview is not None
        assert (preview.port, preview.path, preview.url, preview.by_agent) == (
            5173,
            "/app/",
            None,
            False,
        )
        await owner.client.send(PreviewSet(url="https://EXAMPLE.com"))
        preview = (await guest.next(PreviewChanged)).preview
        assert preview is not None
        assert (preview.url, preview.title) == ("https://example.com/", "example.com")
        with pytest.raises(CommandRejected):
            await guest.client.send(PreviewSet(url="https://example.com"))
        # What a client that skips the checks sends is checked again by the host.
        for raw in ("javascript:alert(1)", "https://a:b@example.com", "ftp://example.com"):
            with pytest.raises(CommandRejected):
                await owner.client.send(PreviewSet.model_construct(url=raw, port=None, title=None))
        with pytest.raises(CommandRejected):
            await owner.client.send(
                PreviewSet.model_construct(url="https://example.com", port=3000, title=None)
            )
        assert session.host.actor.state.preview == preview
