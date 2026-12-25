"""Taking a task of a team (ADR 0057, 0058): the hub gives it to this person first, then a session
starts for it on this computer, in a worktree cut from the base as the remote has it now.

What the task says is not sent to the agent here. The app that showed the text sends it, as the
person's own prompt (`task.start`); the answer holds the task as it was taken.

Its work goes to the others when the person sends it for review: the branch is pushed and a pull
request opened by the daemon, with the person's own sign-in. The agent has no part in that.
"""

import asyncio
from pathlib import Path
from urllib.parse import urlencode
from uuid import uuid4

import structlog
from pydantic import BaseModel, ValidationError

from plural.agent_setup import Choice
from plural.daemon import worktrees
from plural.daemon.github import GitHub
from plural.daemon.operations import Operations, Problem
from plural.daemon.pulls import LineRemark, Pull
from plural.daemon.worktrees import Worktree, WorktreeError
from plural.host.account import AccountStore
from plural.host.hub import HubClient, HubRefused, HubUnreachable
from plural.protocol.hub import (
    ChannelPage,
    TaskState,
    TaskVerb,
    TaskWatchPage,
    TaskWatchPut,
    TaskWatchSaved,
    TeamTask,
    TeamTaskAction,
    TeamTaskLinks,
)
from plural.security.secrets import Redactor

GITHUB = "github.com/"

log = structlog.get_logger(__name__)


def _unread() -> Problem:
    return Problem(
        503, "github_unread", "GitHub did not say: sign in with `gh auth login` and try again"
    )


class TaskDesk:
    def __init__(self, accounts: AccountStore, operations: Operations, github: GitHub) -> None:
        self._accounts = accounts
        self._operations = operations
        self._github = github

    async def take(
        self,
        task_id: str,
        text_version: int,
        folder: Path,
        *,
        name: str,
        choice: Choice,
        relay_on_request: bool,
        over: bool = False,
    ) -> dict[str, object]:
        """`text_version` is the version the person read: the hub gives no other. What can fail
        without the hub is tried before it, and what fails after it gives the task back. `over`: an
        admin takes it from who has it."""
        task = await self._ask("GET", f"/v1/tasks/{task_id}", TeamTask)
        if task.text_version != text_version:
            raise Problem(409, "text_changed", "somebody changed the task: read it again first")
        begin = await self._operations.start_task(
            folder, task, await self._base(task), name=name, choice=choice
        )
        verb = TaskVerb.TAKE_OVER if over else TaskVerb.TAKE
        taken = await self._act(task_id, TeamTaskAction(verb=verb, text_version=text_version))
        try:
            room = await begin(relay_on_request)
        except BaseException as error:
            # Also when whoever asked is gone: nobody would know why the task is taken.
            given = await asyncio.shield(self._give_back(taken))
            if isinstance(error, Problem) and not given:
                raise Problem(
                    error.status,
                    error.code,
                    f"{error}. The task is still yours: give it back by hand",
                ) from error
            raise
        return {**room, "task": taken.model_dump(mode="json")}

    async def outgoing(self, room: str) -> dict[str, object]:
        """What sending the session's task for review would push, for the person to look at."""
        worktree = await self._operations.task_worktree(room)
        task, repo = await self._task_of(worktree)
        try:
            found = await worktrees.outgoing(worktree, again=task.pull_request is not None)
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error
        return {
            "task": task.model_dump(mode="json"),
            "branch": worktree.remote_branch,
            "base": worktree.base,
            # The base as git names it in the session's folder.
            "upstream": f"{worktree.remote}/{worktree.base}",
            "commits": list(found.commits),
            "uncommitted": list(found.uncommitted),
            "files": found.files,
            # Whether a pull request can be opened from here, or only its page offered.
            "opens": repo.startswith(GITHUB) and await self._github.signed_in(),
        }

    async def send_for_review(
        self, room: str, *, files: str, title: str, text: str
    ) -> dict[str, object]:
        """Each step finds what an earlier try left done, so a sending that failed half way is
        simply sent again."""
        worktree = await self._operations.task_worktree(room)
        task, repo = await self._task_of(worktree)
        try:
            await worktrees.send(worktree, repo, message=title, files=files)
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error
        opened, page = None, None
        if repo.startswith(GITHUB):
            opened, page = await self._github.pull_request(
                repo.removeprefix(GITHUB),
                branch=worktree.remote_branch,
                base=worktree.base,
                title=title,
                text=text,
            )
        links = TeamTaskLinks(
            branch=worktree.remote_branch,
            **({"pull_request": opened} if opened is not None else {}),
        )
        body = links.model_dump_json(exclude_unset=True).encode()
        task = await self._ask("PATCH", f"/v1/tasks/{task.id}/links", TeamTask, data=body)
        if task.state == TaskState.TAKEN:
            task = await self._act(task.id, TeamTaskAction(verb=TaskVerb.REVIEW))
        return {
            "task": task.model_dump(mode="json"),
            "pull_request": opened or task.pull_request,
            "page": page,
        }

    async def hand_over(
        self, room: str, *, files: str, note: str, to_account: str | None
    ) -> dict[str, object]:
        """The session's work goes to its branch, and the task waits for a colleague, or for
        whoever takes it first (ADR 0063). It stays this person's until then."""
        worktree = await self._operations.task_worktree(room)
        task, repo = await self._task_of(worktree)
        try:
            pushed, changed = await worktrees.hand_over(
                worktree, repo, message=f"Work in progress: {task.title}", files=files
            )
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error
        if pushed and task.branch != worktree.remote_branch:
            body = TeamTaskLinks(branch=worktree.remote_branch)
            data = body.model_dump_json(exclude_unset=True).encode()
            await self._ask("PATCH", f"/v1/tasks/{task.id}/links", TeamTask, data=data)
        action = TeamTaskAction(
            verb=TaskVerb.HAND_OVER,
            to_account=to_account,
            # What the person missed when they read it, as in anything else sent to colleagues.
            note=Redactor().redact(note),
            files=changed,
        )
        return {"task": (await self._act(task.id, action)).model_dump(mode="json")}

    async def pull_request(self, room: str) -> dict[str, object]:
        """How the pull request of the session's task stands, and whether the session is still at
        what was pushed: only then is a failed check about what is in its folder."""
        worktree, task, pull = await self._pull_of(room)
        found = await self._github.standing(pull)
        if found is None:
            raise _unread()
        try:
            head, dirty = await worktrees.head(worktree)
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error
        return {
            **found.model_dump(mode="json"),
            "task": task.model_dump(mode="json"),
            "as_pushed": head == found.head and not dirty,
        }

    async def failures(self, room: str) -> dict[str, object]:
        """What its failed checks said."""
        _, _, pull = await self._pull_of(room)
        found = await self._github.failures(pull)
        if found is None:
            raise _unread()
        return {"items": [item.model_dump(mode="json") for item in found]}

    async def change(self, task_id: str, folder: Path) -> dict[str, object]:
        """The work on somebody's task, for a colleague to read in their own clone: where it is and
        between which commits. It is only fetched."""
        task = await self._ask("GET", f"/v1/tasks/{task_id}", TeamTask)
        if task.repo is None or task.branch is None or task.state != TaskState.REVIEW:
            raise Problem(409, "nothing_to_read", "nothing of this task is sent for review")
        try:
            repo, base, head = await worktrees.pushed_change(
                folder, task.repo, await self._base(task), task.branch
            )
        except WorktreeError as error:
            raise Problem(409, error.code, str(error)) from error
        return {"path": str(repo), "base": base, "head": head}

    async def remark(
        self, task_id: str, head: str, remarks: tuple[LineRemark, ...]
    ) -> dict[str, object]:
        """What the person says about it goes to its pull request, from where the taker's app
        brings it to their session."""
        task = await self._ask("GET", f"/v1/tasks/{task_id}", TeamTask)
        pull = Pull.of(task.pull_request, task.repo)
        if pull is None:
            raise Problem(409, "no_pull_request", "this task has no pull request on GitHub yet")
        url = await self._github.remark(pull, head, remarks)
        if url is None:
            raise Problem(
                502, "remarks_failed", "GitHub did not take the remarks: is `gh` signed in?"
            )
        return {"url": url}

    async def watch(self, channel: str, asked: TaskWatchPut) -> dict[str, object]:
        """Which events of a repository suggest tasks in a channel (ADR 0061): kept by the hub,
        then GitHub is told where to send them. Where `gh` cannot, the person does it by hand and
        needs the address and the secret."""
        path, body = f"/v1/channels/{channel}/watches", asked.model_dump_json().encode()
        saved = await self._ask("PUT", path, TaskWatchSaved, data=body)
        repo, hook = saved.watch.repo.removeprefix(GITHUB), saved.hook
        connected = await self._github.connect_hook(
            repo, url=hook.url, secret=hook.secret, events=hook.events
        )
        by_hand = {
            **hook.model_dump(mode="json"),
            "page": f"https://github.com/{repo}/settings/hooks/new",
        }
        return {
            "watch": saved.watch.model_dump(mode="json"),
            "hook": None if connected else by_hand,
        }

    async def unwatch(self, channel: str, watch_id: str) -> dict[str, object]:
        """`disconnected` is false when the webhook stays on GitHub: the hub refuses what it sends,
        so it does no harm there."""
        page = await self._ask("GET", f"/v1/channels/{channel}/watches", TaskWatchPage)
        watch = next((item for item in page.items if item.id == watch_id), None)
        if watch is None:
            raise Problem(404, "not_found", "nothing is watched there any more")
        await self._send("DELETE", f"/v1/watches/{watch.id}")
        repo = watch.repo.removeprefix(GITHUB)
        gone = await self._github.disconnect_hook(repo, f"/webhooks/github/{watch.id}")
        return {"disconnected": gone}

    async def _pull_of(self, room: str) -> tuple[Worktree, TeamTask, Pull]:
        worktree = await self._operations.task_worktree(room)
        task, repo = await self._task_of(worktree)
        pull = Pull.of(task.pull_request, repo)
        if pull is None:
            raise Problem(409, "no_pull_request", "this task has no pull request on GitHub yet")
        return worktree, task, pull

    async def _task_of(self, worktree: Worktree) -> tuple[TeamTask, str]:
        """The task as the hub has it, and its repository; refused before anything is pushed when
        it is no longer this person's."""
        task = await self._ask("GET", f"/v1/tasks/{worktree.task}", TeamTask)
        entitlement = self._accounts.load()
        mine = None if entitlement is None else entitlement.account
        if task.state not in (TaskState.TAKEN, TaskState.REVIEW) or task.taken_by != mine:
            raise Problem(409, "not_yours", "you do not have this task any more")
        if task.repo is None:
            raise Problem(409, "no_repository", "say first which repository this task is about")
        return task, task.repo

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

    async def _give_back(self, taken: TeamTask) -> bool:
        """One that somebody else had goes back to them, and any other to the channel."""
        verb = TaskVerb.GIVE_BACK if taken.last_from is None else TaskVerb.UNTAKE
        try:
            await self._act(taken.id, TeamTaskAction(verb=verb))
        except Problem as problem:
            log.warning("daemon.task_not_given_back", task=taken.id, code=problem.code)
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
        reply = await self._send(method, path, data=data, query=query, key=key)
        try:
            return answer.model_validate_json(reply)
        except ValidationError as error:
            raise Problem(502, "hub_unreachable", "the hub did not answer") from error

    async def _send(
        self, method: str, path: str, *, data: bytes = b"", query: str = "", key: str | None = None
    ) -> bytes:
        try:
            return await HubClient(self._accounts).forward(
                method, path, data, query=query, idempotency_key=key
            )
        except HubRefused as error:
            raise Problem(error.status, error.code, str(error)) from error
        except HubUnreachable as error:
            raise Problem(502, "hub_unreachable", "the hub did not answer") from error
