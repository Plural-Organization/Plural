"""The agent's way to the host's own window (ADR 0064): what it asks to open is looked up here and
sent by the session to the host's apps alone."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Final

from plural.agent.sandbox.base import PathOutsideWorkspace, Workspace
from plural.agent.tools.extra.app_open import NotOpened
from plural.agent.tools.extra.team_tasks import TasksUnavailable
from plural.host.inbox import AppRequest, Inbox
from plural.host.team_acts import HubActs
from plural.protocol.events import AppAsked
from plural.protocol.models import AppPlace

OF_CHANNEL: Final[dict[AppPlace, str]] = {
    AppPlace.TASKS: "the tasks",
    AppPlace.TEAM_FILES: "the files",
    AppPlace.CONTEXT: "the pages",
    AppPlace.CHAT: "the chat",
}
NAMED: Final[dict[AppPlace, str]] = {
    AppPlace.PREVIEW: "the built-in browser",
    AppPlace.REVIEW: "the window that sends the work for review",
    AppPlace.INVITE: "the invite links",
    AppPlace.CHAPTERS: "the changes by chapter",
    AppPlace.INBOX: "their inbox",
}


class AppWindow:
    def __init__(
        self,
        inbox: Inbox,
        acts: HubActs,
        workspace: Workspace,
        own_task: Callable[[], Awaitable[str | None]],
    ) -> None:
        self._inbox = inbox
        self._acts = acts
        self._workspace = workspace
        self._own_task = own_task

    async def open(self, place: AppPlace, target: str | None, channel: str | None) -> str:
        try:
            event, shown = await self._asked(place, target, channel)
        except TasksUnavailable as error:
            raise NotOpened(str(error)) from None
        reply: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        self._inbox.put(AppRequest(event=event, reply=reply))
        if not await reply:
            raise NotOpened("no Plural window of theirs is connected to this session now")
        return shown

    async def _asked(
        self, place: AppPlace, target: str | None, channel: str | None
    ) -> tuple[AppAsked, str]:
        if place is AppPlace.FILE:
            return self._file(target)
        if place is AppPlace.TEAM_FILE:
            if target is None:
                raise NotOpened("say which file, by its id from `file_list`")
            return AppAsked(place=place, target=target.removeprefix("plural-attachment:")), target
        if place is AppPlace.TASK:
            task = await self._acts.read(await self._acts.task_id(channel, target))
            return AppAsked(place=place, target=task.id), f"t{task.number} {task.title!r}"
        if place in OF_CHANNEL:
            found = await self._acts.find(channel or target)
            where = found.channel
            event = AppAsked(place=place, target=where.id, organization=where.organization_id)
            return event, f"{OF_CHANNEL[place]} of #{where.name}"
        if place is AppPlace.REVIEW and await self._own_task() is None:
            raise NotOpened(
                "this session was not started for a channel's task, so there is no such window. "
                "Its work goes out by git, or by a pull request, when they ask for that"
            )
        return AppAsked(place=place), NAMED.get(place, f"the {place.value}")

    def _file(self, target: str | None) -> tuple[AppAsked, str]:
        if target is None:
            raise NotOpened("say which file, by its path in the workspace")
        try:
            path = self._workspace.resolve(target)
        except PathOutsideWorkspace:
            raise NotOpened(f"{target} is outside the session's folder") from None
        name = self._workspace.relative(path)
        if not path.is_file():
            raise NotOpened(f"{name} is not a file")
        return AppAsked(place=AppPlace.FILE, target=name), name
