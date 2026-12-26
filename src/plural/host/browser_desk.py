"""The agent's way to the pages of the host's app (ADR 0065): the session sends each step to the
app that offered its browser, and what the app answers comes back here."""

import asyncio
import base64
import binascii
import re
from typing import Final

from plural.agent.media import image_type, picture
from plural.agent.providers.base import LlmImage
from plural.agent.tools.extra.browser import BrowserSeen, BrowserStep, BrowserUnavailable
from plural.core.ports import IdGenerator
from plural.host.inbox import BrowserRequest, Inbox
from plural.protocol.commands import BrowserAnswer
from plural.protocol.events import BrowserAsked
from plural.protocol.models import BrowserAct
from plural.protocol.preview import SiteTarget, preview_target

# Longer than the app itself takes to give up on a page.
ANSWER_S: Final = 60
_SITE: Final = re.compile(r"https?://[A-Za-z0-9.-]+(?::[0-9]+)?")
NO_APP: Final = (
    "there is no Plural desktop app with this session open on this computer, so there is no "
    "browser to use. Ask the person to open the session in the app, or check the page with a "
    "command"
)


class AppBrowser:
    def __init__(self, inbox: Inbox, ids: IdGenerator) -> None:
        self._inbox = inbox
        self._ids = ids
        # The sites the agent was let open in this session: it may look at those again.
        self._sites: set[str] = set()

    async def do(self, step: BrowserStep) -> BrowserSeen:
        outside = step.url is not None and isinstance(preview_target(step.url), SiteTarget)
        asked = BrowserAsked(
            ask_id=self._ids.new("b_"),
            act=step.act,
            tab=step.tab,
            url=step.url,
            new_tab=step.new_tab,
            ref=step.ref,
            x=step.x,
            y=step.y,
            text=step.text,
            accept=step.accept,
            site=step.site,
            sites=tuple(sorted(self._sites)),
        )
        reply: asyncio.Future[BrowserAnswer | None] = asyncio.get_running_loop().create_future()
        self._inbox.put(BrowserRequest(event=asked, reply=reply))
        try:
            async with asyncio.timeout(ANSWER_S):
                answer = await reply
        except TimeoutError:
            raise BrowserUnavailable("the browser did not answer in a minute") from None
        if answer is None:
            raise BrowserUnavailable(NO_APP)
        # A site sends one on to another address of its own; where it led is what was let open.
        if step.act is BrowserAct.OPEN and outside and answer.ok and answer.site is not None:
            self._sites.update(_SITE.findall(answer.site))
        return BrowserSeen(
            text=answer.text,
            ok=answer.ok,
            tab=answer.tab,
            site=answer.site,
            picture=_picture(answer.picture_b64),
        )


def _picture(data_b64: str | None) -> LlmImage | None:
    if data_b64 is None:
        return None
    try:
        data = base64.b64decode(data_b64, validate=True)
    except binascii.Error:
        return None
    kind = image_type(data)
    return None if kind is None else picture(data, kind)
