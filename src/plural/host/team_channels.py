"""What the agent's tools for a channel's tasks and files share: finding the channel by its name
among those of the person's organizations, and asking the hub as the signed-in account."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Final
from urllib.parse import urlencode

from pydantic import BaseModel, ValidationError

from plural.agent.tools.extra.team_tasks import TasksUnavailable
from plural.host.hub import HubRefused, HubUnreachable
from plural.host.org_context import Forward
from plural.protocol.hub import (
    Attachment,
    AttachmentUpload,
    Channel,
    ChannelPage,
    OrganizationPage,
    OrgMemberPage,
)

CHANNELS_NAMED: Final = 40


@dataclass(frozen=True, slots=True)
class Place:
    organization: str
    channel: Channel


def same(one: str, other: str) -> bool:
    return " ".join(one.split()).casefold() == " ".join(other.split()).casefold()


class HubChannels:
    def __init__(self, client: Forward, channel: Callable[[], str | None] = lambda: None) -> None:
        self._client = client
        self._channel = channel

    def follow(self, channel: Callable[[], str | None]) -> None:
        """Where the room is shown, once the host knows; None when it is private."""
        self._channel = channel

    async def upload(self, channel: str, file: AttachmentUpload) -> Attachment:
        data = file.model_dump_json(exclude_none=True).encode()
        try:
            return await self.ask(
                "POST", f"/v1/channels/{channel}/attachments", Attachment, data=data
            )
        except HubUnreachable:
            raise TasksUnavailable("the hub did not take the file, try again later") from None

    async def find(self, name: str | None) -> Place:
        """The channel by its name. None or several that fit are told, never guessed between."""
        own = self._channel()
        places = [
            Place(view.organization.name, channel)
            for orgs in await self.pages("/v1/orgs", OrganizationPage)
            for view in orgs.items
            for page in await self.pages(f"/v1/orgs/{view.organization.id}/channels", ChannelPage)
            for channel in page.items
            if channel.archived_at is None
        ]
        if name is None:
            if own is None:
                raise TasksUnavailable(
                    "this session is not shown in a channel, so say which one. "
                    f"There are: {self._names(places)}"
                )
            found = [place for place in places if place.channel.id == own]
        else:
            wanted = name.strip().lstrip("#")
            found = [
                place
                for place in places
                if place.channel.id == wanted
                or same(place.channel.name, wanted)
                or same(f"{place.organization}/{place.channel.name}", wanted.replace("/#", "/"))
            ]
        if len(found) == 1:
            return found[0]
        if not found:
            raise TasksUnavailable(
                f"there is no such channel. Ask the person which one: {self._names(places)}"
            )
        # Two in one organization may have the same name, so here each comes with its id.
        fits = ", ".join(f"{p.organization}/{p.channel.name} ({p.channel.id})" for p in found)
        raise TasksUnavailable(
            f"more than one channel is called that. Ask the person which one: {fits}"
        )

    @staticmethod
    def _names(places: Sequence[Place]) -> str:
        names = [f"{place.organization}/{place.channel.name}" for place in places]
        more = ", …" if len(names) > CHANNELS_NAMED else ""
        return (", ".join(names[:CHANNELS_NAMED]) or "none yet") + more

    async def pages[T: (OrganizationPage, ChannelPage, OrgMemberPage)](
        self, path: str, answer: type[T]
    ) -> list[T]:
        pages: list[T] = []
        cursor: str | None = None
        while True:
            query = urlencode({"cursor": cursor}) if cursor else ""
            try:
                page = await self.ask("GET", path, answer, query=query)
            except HubUnreachable:
                raise TasksUnavailable("the hub did not answer, try again later") from None
            pages.append(page)
            if (cursor := page.next_cursor) is None:
                return pages

    async def ask[T: BaseModel](
        self,
        method: str,
        path: str,
        answer: type[T],
        *,
        data: bytes = b"",
        query: str = "",
        key: str | None = None,
    ) -> T:
        try:
            reply = await self._client.forward(method, path, data, query=query, idempotency_key=key)
            return answer.model_validate_json(reply)
        except HubRefused as error:
            what = path.rpartition("/")[2]
            in_channel = path.startswith("/v1/channels/") and what in ("tasks", "files")
            if in_channel and error.status in (404, 405):
                # The channel was just listed, so it is the route that is not there.
                raise TasksUnavailable(f"this Plural server has no {what} yet") from None
            raise TasksUnavailable(f"the hub refused it: {error}") from None
        except ValidationError:
            raise HubUnreachable("the hub sent an answer this version cannot read") from None
