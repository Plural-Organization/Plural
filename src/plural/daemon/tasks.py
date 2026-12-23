"""Taking a task of a team (ADR 0057, 0058): the hub gives it to this person first, then a session
starts for it on this computer, in a worktree cut from the base as the remote has it now.

What the task says is not sent to the agent here. The app that showed the text sends it, as the
person's own prompt (`task.start`); the answer holds the task as it was taken.
"""

import asyncio
from pathlib import Path
from urllib.parse import urlencode
from uuid import uuid4

import structlog
from pydantic import BaseModel, ValidationError

from plural.agent_setup import Choice
from plural.daemon.operations import Operations, Problem
from plural.host.account import AccountStore
from plural.host.hub import HubClient, HubRefused, HubUnreachable
from plural.protocol.hub import ChannelPage, TaskVerb, TeamTask, TeamTaskAction

log = structlog.get_logger(__name__)


class TaskDesk:
    def __init__(self, accounts: AccountStore, operations: Operations) -> None:
        self._accounts = accounts
        self._operations = operations

    async def take(
        self,
        task_id: str,
        text_version: int,
        folder: Path,
        *,
        name: str,
        choice: Choice,
        relay_on_request: bool,
    ) -> dict[str, object]:
        """`text_version` is the version the person read: the hub gives no other. What can fail
        without the hub is tried before it, and what fails after it gives the task back."""
        task = await self._ask("GET", f"/v1/tasks/{task_id}", TeamTask)
        if task.text_version != text_version:
            raise Problem(409, "text_changed", "somebody changed the task: read it again first")
        begin = await self._operations.start_task(
            folder, task, await self._base(task), name=name, choice=choice
        )
        taken = await self._act(
            task_id, TeamTaskAction(verb=TaskVerb.TAKE, text_version=text_version)
        )
        try:
            room = await begin(relay_on_request)
        except BaseException as error:
            # Also when whoever asked is gone: nobody would know why the task is taken.
            given = await asyncio.shield(self._give_back(task_id))
            if isinstance(error, Problem) and not given:
                raise Problem(
                    error.status,
                    error.code,
                    f"{error}. The task is still yours: give it back by hand",
                ) from error
            raise
        return {**room, "task": taken.model_dump(mode="json")}

    async def _base(self, task: TeamTask) -> str | None:
        """The branch the channel names for the task's repository, or None for its main one."""
        cursor: str | None = None
        while True:
            page = await self._ask(
                "GET",
                f"/v1/orgs/{task.organization_id}/channels",
                ChannelPage,
                query=urlencode({"cursor": cursor}) if cursor else "",
            )
            for channel in page.items:
                if channel.id == task.channel_id:
                    return next((repo.base for repo in channel.repos if repo.id == task.repo), None)
            cursor = page.next_cursor
            if cursor is None:
                return None

    async def _act(self, task_id: str, action: TeamTaskAction) -> TeamTask:
        body = action.model_dump_json(exclude_unset=True).encode()
        path, key = f"/v1/tasks/{task_id}/actions", uuid4().hex
        try:
            return await self._ask("POST", path, TeamTask, data=body, key=key)
        except Problem as problem:
            if problem.code != "hub_unreachable":
                raise
        # The answer may be what was lost: with the same key the hub gives it once more.
        return await self._ask("POST", path, TeamTask, data=body, key=key)

    async def _give_back(self, task_id: str) -> bool:
        try:
            await self._act(task_id, TeamTaskAction(verb=TaskVerb.GIVE_BACK))
        except Problem as problem:
            log.warning("daemon.task_not_given_back", task=task_id, code=problem.code)
            return False
        return True

    async def _ask[T: BaseModel](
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
            reply = await HubClient(self._accounts).forward(
                method, path, data, query=query, idempotency_key=key
            )
            return answer.model_validate_json(reply)
        except HubRefused as error:
            raise Problem(error.status, error.code, str(error)) from error
        except (HubUnreachable, ValidationError) as error:
            raise Problem(502, "hub_unreachable", "the hub did not answer") from error
