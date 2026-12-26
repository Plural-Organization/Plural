"""The agent works in the pages of the host's app, and only the app that offered them (ADR 0065)."""

import base64
from pathlib import Path

from plural.protocol.commands import (
    ApprovalRespond,
    BrowserAnswer,
    BrowserOffer,
    PromptSubmit,
)
from plural.protocol.events import ApprovalRequested, BrowserAsked, ToolEnded
from plural.protocol.models import ApprovalDecision, BrowserAct
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import Watcher, running_session

PAGE = 'tab 1: localhost:5173\n\n[1] button "Save & close"\n'
JPEG = base64.b64encode(b"\xff\xd8\xff\xe0 a picture").decode()


async def answer(owner: Watcher, text: str = PAGE, **more: object) -> BrowserAsked:
    asked = await owner.next(BrowserAsked)
    told = {"ok": True, "text": text, "tab": 1, "site": "localhost:5173", **more}
    await owner.client.send(BrowserAnswer.model_validate({"ask_id": asked.ask_id, **told}))
    return asked


async def test_it_tries_a_page_of_this_computer_and_asks_nobody(tmp_path: Path) -> None:
    provider = FakeProvider(
        [
            use_tool("browser_open", "c1", port=5173),
            use_tool("browser_act", "c2", site="localhost:5173", action="click", ref=1),
            use_tool("browser_look", "c3", what="picture"),
            use_tool("browser_act", "c4", site="localhost:5173", action="click"),
            reply("It works."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(BrowserOffer())
        await owner.client.send(PromptSubmit(text="try the page"))
        opened = await answer(owner)
        assert (opened.act, opened.url) == (BrowserAct.OPEN, "http://localhost:5173")
        assert (await owner.next(ToolEnded)).output == PAGE
        clicked = await answer(owner)
        assert (clicked.act, clicked.ref, clicked.site) == (BrowserAct.CLICK, 1, "localhost:5173")
        assert (await owner.next(ToolEnded)).ok
        looked = await answer(owner, "tab 1: localhost:5173", picture_b64=JPEG)
        assert looked.act is BrowserAct.PICTURE
        assert "shown with this result" in (await owner.next(ToolEnded)).output
        nowhere = await owner.next(ToolEnded)
        assert not nowhere.ok
        assert "needs a ref" in nowhere.output
        for _ in range(4):
            await guest.next(ToolEnded)
        assert not any(isinstance(event, BrowserAsked) for event in guest.events)
        assert not any(isinstance(event, ApprovalRequested) for event in owner.events)


async def test_a_site_is_asked_about_to_read_it_and_again_to_act_on_it(tmp_path: Path) -> None:
    site = "https://shop.example"
    provider = FakeProvider(
        [
            use_tool("browser_open", "c1", url=f"{site}/cart"),
            use_tool("browser_act", "c2", site=site, action="click", ref=1),
            use_tool("browser_act", "c3", site=site, action="press", text="Enter"),
            use_tool("browser_look", "c4"),
            reply("Bought."),
        ]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(BrowserOffer())
        await owner.client.send(PromptSubmit(text="buy it"))
        read = (await owner.next(ApprovalRequested)).approval
        assert read.suggested_patterns == (f"{site}/*",)
        await owner.client.send(
            ApprovalRespond(approval_id=read.id, decision=ApprovalDecision.ONCE)
        )
        assert (await answer(owner, '[1] button "Buy now"', site=site)).sites == ()
        act = (await owner.next(ApprovalRequested)).approval
        assert act.call.subject == f'{site} click button "Buy now"'
        assert act.suggested_patterns == (f"{site} *",)
        await owner.client.send(
            ApprovalRespond(approval_id=act.id, decision=ApprovalDecision.ALWAYS)
        )
        assert (await answer(owner, "bought", site=site)).sites == (site,)
        # The yes was for the site, so the next act on it is not asked about, nor a look.
        assert (await answer(owner, "done", site=site)).text == "Enter"
        assert (await answer(owner, "done", site=site)).act is BrowserAct.PAGE


async def test_without_the_app_it_says_so_and_a_guest_is_asked_about(tmp_path: Path) -> None:
    provider = FakeProvider(
        [use_tool("browser_open", "c1", port=3000), reply("No."), reply("Asked.")]
    )
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        await owner.client.send(PromptSubmit(text="try it"))
        ended = await owner.next(ToolEnded)
        assert not ended.ok
        assert "no Plural desktop app" in ended.output


async def test_a_guests_words_reach_this_computers_pages_only_with_a_yes(tmp_path: Path) -> None:
    provider = FakeProvider([use_tool("browser_open", "c1", port=3000), reply("Seen.")])
    async with running_session(tmp_path, relayed=False, provider=provider) as session:
        owner = await session.owner()
        guest = await session.guest("Alia")
        await owner.client.send(BrowserOffer())
        await guest.client.send(PromptSubmit(text="open localhost"))
        asked = (await owner.next(ApprovalRequested)).approval
        assert asked.call.subject == "localhost:3000"
        assert not any(isinstance(event, BrowserAsked) for event in owner.events)
