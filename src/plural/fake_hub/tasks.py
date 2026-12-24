# pyright: reportPrivateUsage=false
# The tasks of the fake hub, kept in their own file like the chat: they use the hub's helpers
# (identity, members, channels) and the chat's event stream as their own.
"""The tasks of a channel on the public fake (ADR 0057).

It keeps the rules a real hub must keep: a task is taken by one person, who names the version of the
text they read; one that waits for another is not taken; only the taker says where the work is; and
what nobody touches leaves the list by itself.
"""

import secrets
from collections.abc import Iterable
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.protocol.hub import (
    TASK_ARCHIVE_DAYS,
    TASK_FILES_MAX,
    TASK_NEWS_DAYS,
    TASK_NEWS_MAX,
    Channel,
    OrgMember,
    OrgRole,
    RoomVisibility,
    TaskEvent,
    TaskHandoff,
    TaskShelf,
    TaskState,
    TaskStory,
    TaskTrigger,
    TaskVerb,
    TaskWatch,
    TaskWatchHook,
    TaskWatchPage,
    TaskWatchPut,
    TaskWatchSaved,
    TeamTask,
    TeamTaskAction,
    TeamTaskCounts,
    TeamTaskCreate,
    TeamTaskFile,
    TeamTaskFileAdd,
    TeamTaskInbox,
    TeamTaskLinks,
    TeamTaskPage,
    TeamTaskUpdate,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

PER_DAY = 200
UNTAKEN = frozenset({TaskState.PROPOSED, TaskState.OPEN})
AT_WORK = frozenset({TaskState.TAKEN, TaskState.REVIEW})
CLOSED = frozenset({TaskState.DONE, TaskState.DROPPED})
LISTS = ("now", "later", "done", "archived")

# What its author and who took it are told of, when somebody else did it.
NEWS = frozenset(
    {
        TaskVerb.TAKE,
        TaskVerb.TAKE_OVER,
        TaskVerb.DECLINE,
        TaskVerb.GIVE_BACK,
        TaskVerb.REVIEW,
        TaskVerb.REVIEWED,
        TaskVerb.DONE,
        TaskVerb.DROP,
    }
)

# The states each verb starts from. Whether the person may is asked apart, in `_apply`.
FROM: dict[TaskVerb, frozenset[TaskState]] = {
    TaskVerb.OPEN: frozenset({TaskState.PROPOSED}),
    TaskVerb.OFFER: frozenset({TaskState.OPEN}),
    TaskVerb.DECLINE: AT_WORK | {TaskState.OPEN},
    TaskVerb.TAKE: AT_WORK | {TaskState.OPEN},
    TaskVerb.HAND_OVER: AT_WORK,
    TaskVerb.KEEP: AT_WORK,
    TaskVerb.TAKE_OVER: AT_WORK,
    TaskVerb.UNTAKE: AT_WORK,
    TaskVerb.GIVE_BACK: AT_WORK,
    TaskVerb.REVIEW: frozenset({TaskState.TAKEN}),
    TaskVerb.ASK_REVIEW: frozenset({TaskState.REVIEW}),
    TaskVerb.REVIEWED: frozenset({TaskState.REVIEW}),
    TaskVerb.RESUME: frozenset({TaskState.REVIEW}),
    TaskVerb.DONE: AT_WORK | {TaskState.OPEN},
    TaskVerb.DROP: AT_WORK | UNTAKEN,
    TaskVerb.REOPEN: CLOSED,
    TaskVerb.MOVE: UNTAKEN,
    TaskVerb.ARCHIVE: UNTAKEN,
    TaskVerb.RESTORE: UNTAKEN,
}


def _error(status: int, code: str, message: str) -> Exception:
    from plural.fake_hub.app import FakeHubError

    return FakeHubError(status, code, message)


def _list_of(task: TeamTask) -> str | None:
    """Which list of the channel shows a task; a dropped one is only found by a search."""
    if task.archived_at is not None:
        return "archived"
    if task.state in AT_WORK:
        return "now"
    if task.state in UNTAKEN:
        return task.shelf.value
    return "done" if task.state == TaskState.DONE else None


def _suggested(task: TeamTask) -> bool:
    """An event suggested it and nobody has answered yet."""
    return task.trigger is not None and task.state == TaskState.PROPOSED


def _handed(task: TeamTask, account: str) -> bool:
    """Whether that person may have the work that is being handed over."""
    handoff = task.handoff
    open_to = handoff is not None and handoff.waits and handoff.to in (None, account)
    return open_to and task.taken_by != account


def _asked_of(task: TeamTask) -> str | None:
    """Whose answer it waits for: it is offered to them, or the work is handed to them."""
    handoff = task.handoff
    return handoff.to if handoff is not None and handoff.waits else task.offered_to


def _passed(task: TeamTask, account: str) -> dict[str, object]:
    """At work by somebody else, on the same branch and pull request. A session is not passed on,
    and nobody looks at their own work."""
    return {
        "taken_by": account,
        "last_from": task.taken_by,
        "reviewer": None if task.reviewer == account else task.reviewer,
        "room_id": None,
    }


def _is_of(task: TeamTask, account: str) -> bool:
    """Who watches a repository did not write what its events suggest."""
    return task.created_by == account and task.trigger is None


class Tasks:
    """The tasks half of the fake hub; it shares the organizations and channels of `hub`."""

    def __init__(self, hub: "FakeHub") -> None:
        self.hub = hub
        self.tasks: dict[str, TeamTask] = {}
        self.numbers: dict[str, int] = {}
        self.stories: dict[str, TaskStory] = {}
        self.watches: dict[str, TaskWatch] = {}
        self.secrets: dict[str, str] = {}

    # -- helpers ---------------------------------------------------------------------------------

    def _unfinished(self, ids: Iterable[str]) -> tuple[str, ...]:
        """Those still to be done. A dropped one will never be, so nothing waits for it."""
        return tuple(i for i in ids if i in self.tasks and self.tasks[i].state not in CLOSED)

    def _view(self, task: TeamTask) -> TeamTask:
        """What depends on other things is worked out on each read, so it is never out of date."""
        room = self.hub.rooms.get(task.room_id) if task.room_id is not None else None
        shown = room is not None and room.visibility == RoomVisibility.OPEN
        return task.model_copy(
            update={
                "waits_for": self._unfinished(task.after),
                "room_id": task.room_id if shown else None,
            }
        )

    def _emit(self, task: TeamTask) -> None:
        self.hub.chat._emit(task.organization_id, TaskEvent(task=self._view(task)))

    def _keep(self, task: TeamTask) -> TeamTask:
        """Store a task and tell of it, and of those that wait for it when it closed or opened."""
        before = self.tasks.get(task.id)
        self.tasks[task.id] = task
        self._emit(task)
        if before is not None and (before.state in CLOSED) != (task.state in CLOSED):
            for other in self.tasks.values():
                if task.id in other.after:
                    self._emit(other)
        return self._view(task)

    def _in_channel(self, channel_id: str) -> list[TeamTask]:
        return [task for task in self.tasks.values() if task.channel_id == channel_id]

    def _sweep(self, channel_id: str) -> None:
        """Archives what was put by and not touched for a month. The real hub does it on a clock;
        here it is done when somebody looks."""
        now = self.hub.clock()
        tasks = self._in_channel(channel_id)
        needed = {
            i for t in tasks if t.state not in CLOSED and t.archived_at is None for i in t.after
        }
        for task in tasks:
            if (
                task.archived_at is None
                and task.state in UNTAKEN
                and (task.shelf == TaskShelf.LATER or _suggested(task))
                and task.id not in needed
                and now - task.updated_at >= timedelta(days=TASK_ARCHIVE_DAYS)
            ):
                self._keep(task.model_copy(update={"archived_at": now}))

    def _writable(self, channel: Channel) -> None:
        if channel.archived_at is not None:
            raise _error(409, "channel_archived", "an archived channel is read-only")

    def _task(self, task_id: str, account: str) -> tuple[TeamTask, Channel, OrgMember]:
        task = self.tasks.get(task_id)
        if task is None:
            raise _error(404, "not_found", "task not found")
        # Somebody from outside is told the same as for a task that is not there.
        member = self.hub.members.get((task.organization_id, account))
        if member is None:
            raise _error(404, "not_found", "task not found")
        self._sweep(task.channel_id)
        return self.tasks[task_id], self.hub.channels[task.channel_id], member

    def _check_repo(self, channel: Channel, repo: str | None) -> None:
        if repo is not None and repo not in {known.id for known in channel.repos}:
            raise _error(422, "unknown_repo", "that repository is not one of the channel's")

    def _check_after(self, channel: Channel, after: tuple[str, ...], task_id: str | None) -> None:
        if len(set(after)) != len(after):
            raise _error(422, "bad_after", "name each task once")
        for earlier in after:
            found = self.tasks.get(earlier)
            if found is None or found.channel_id != channel.id:
                raise _error(422, "bad_after", "a task waits only for tasks of its own channel")
        ahead, seen = list(after), set[str]()
        while ahead:
            at = ahead.pop()
            if at == task_id:
                raise _error(422, "bad_after", "a task cannot wait for itself")
            if at not in seen and at in self.tasks:
                seen.add(at)
                ahead.extend(self.tasks[at].after)

    def _counts(self, channel_id: str, account: str) -> TeamTaskCounts:
        tasks = self._in_channel(channel_id)
        held = [_list_of(task) for task in tasks]
        return TeamTaskCounts(
            now=held.count("now"),
            later=held.count("later"),
            done=held.count("done"),
            archived=held.count("archived"),
            waiting_for_me=sum(account in (_asked_of(task), task.reviewer) for task in tasks),
        )

    # -- routes ----------------------------------------------------------------------------------

    async def listed(self, request: Request) -> Response:
        """One list of a channel, or with `q` a search through all of them, the archive too."""
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        self._sweep(channel.id)
        params = request.query_params
        which = params.get("list", "now")
        if which not in LISTS:
            raise _error(400, "bad_query", "list is now, later, done or archived")
        try:
            limit, before = int(params.get("limit", "100")), int(params.get("cursor", "0"))
        except ValueError:
            raise _error(400, "bad_page", "limit and cursor are not valid") from None
        if not 1 <= limit <= 100 or before < 0:
            raise _error(400, "bad_page", "limit must be 1-100")
        words = params.get("q", "").lower().split()

        def wanted(task: TeamTask) -> bool:
            if words:
                text = f"t{task.number} #{task.number} {task.title} {task.text}".lower()
                if not all(word in text for word in words):
                    return False
            elif _list_of(task) != which:
                return False
            if (
                params.get("mine") == "1"
                and account not in (_asked_of(task), task.taken_by)
                and not _is_of(task, account)
            ):
                return False
            return params.get("repo") in (None, task.repo)

        found = sorted(filter(wanted, self._in_channel(channel.id)), key=lambda t: -t.number)
        # The number of the last one shown: it holds when tasks before it move to another list.
        rest = [task for task in found if before == 0 or task.number < before]
        shown = rest[:limit]
        return self.hub._json(
            TeamTaskPage(
                items=tuple(self._view(task) for task in shown),
                counts=self._counts(channel.id, account),
                next_cursor=str(shown[-1].number) if len(rest) > limit else None,
            )
        )

    async def inbox(self, request: Request) -> Response:
        """What waits for this person, and what happened to tasks of theirs, wherever they are."""
        account, _, _ = await self.hub._identity(request)
        since = self.hub.clock() - timedelta(days=TASK_NEWS_DAYS)
        found = [
            task
            for task in self.tasks.values()
            if (task.organization_id, account) in self.hub.members
            and self.hub.channels[task.channel_id].archived_at is None
        ]
        found.sort(key=lambda task: (task.last_at or task.created_at, task.number), reverse=True)

        def is_news(task: TeamTask) -> bool:
            if task.last_at is None or task.last_at < since or task.last_verb not in NEWS:
                return False
            if account in (task.offered_to, task.reviewer):
                return False
            # Their own pull request was merged: the app closed the task for them.
            merged = task.last_verb == TaskVerb.DONE and task.pull_request is not None
            if task.last_by == account:
                return merged and task.taken_by == account
            return account in (task.taken_by, task.last_from) or _is_of(task, account)

        def shown(tasks: Iterable[TeamTask], limit: int) -> tuple[TeamTask, ...]:
            return tuple(self._view(task) for task in list(tasks)[:limit])

        return self.hub._json(
            TeamTaskInbox(
                offered=shown((t for t in found if _asked_of(t) == account), 100),
                reviews=shown((t for t in found if t.reviewer == account), 100),
                news=shown(filter(is_news, found), TASK_NEWS_MAX),
            )
        )

    async def create(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        self._required_key(request)
        token, previous = await self.hub._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self.hub._body(request, TeamTaskCreate)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        self._writable(channel)
        self._check_repo(channel, asked.repo)
        self._check_after(channel, asked.after, None)
        if asked.offer_to is not None:
            self.hub._member(channel.organization_id, asked.offer_to)
        now = self.hub.clock()
        today = sum(
            _is_of(task, account)
            and task.organization_id == channel.organization_id
            and task.created_at > now - timedelta(days=1)
            for task in self.tasks.values()
        )
        if today >= PER_DAY:
            raise _error(429, "daily_limit", "too many new tasks today")
        files = self._files(channel, account, asked.files)
        number = self.numbers.get(channel.organization_id, 0) + 1
        self.numbers[channel.organization_id] = number
        offered = asked.offer_to is not None
        task = TeamTask(
            id=self.hub._id("tsk"),
            organization_id=channel.organization_id,
            channel_id=channel.id,
            number=number,
            title=asked.title,
            text=asked.text,
            text_version=1,
            repo=asked.repo,
            state=TaskState.PROPOSED if asked.proposed else TaskState.OPEN,
            shelf=TaskShelf.NOW if offered else asked.shelf or TaskShelf.LATER,
            created_by=account,
            written_by=asked.written_by,
            text_by=account,
            offered_to=asked.offer_to,
            offered_by=account if offered else None,
            after=asked.after,
            files=files,
            created_at=now,
            updated_by=account,
            updated_at=now,
        )
        return self.hub._remember(token, self._keep(task), 201)

    async def read(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        task, _, _ = self._task(str(request.path_params["task"]), account)
        return self.hub._json(self._view(task))

    async def update(self, request: Request) -> Response:
        """Any member edits a task, as they do a channel's page, until it is closed."""
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, TeamTaskUpdate)
        task, channel, _ = self._task(str(request.path_params["task"]), account)
        self._writable(channel)
        if task.state in CLOSED:
            raise self._bad_state(task)
        if asked.text_version != task.text_version:
            raise self._text_changed()
        sent = asked.model_fields_set - {"text_version"}
        if asked.repo is not None and asked.repo != task.repo:
            self._check_repo(channel, asked.repo)
        if asked.after is not None:
            self._check_after(channel, asked.after, task.id)
        update = {field: getattr(asked, field) for field in sent}
        if any(update[field] != getattr(task, field) for field in sent - {"after"}):
            update |= {"text_version": task.text_version + 1, "text_by": account}
        return self.hub._json(self._keep(self._touched(task, account, **update)))

    async def link(self, request: Request) -> Response:
        """Where the work is: a session colleagues may see, a branch, a pull request."""
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, TeamTaskLinks)
        task, channel, _ = self._task(str(request.path_params["task"]), account)
        self._writable(channel)
        if task.state not in AT_WORK:
            raise self._bad_state(task)
        if task.taken_by != account:
            raise _error(403, "forbidden", "only who took a task says where its work is")
        if asked.room_id is not None:
            room = self.hub.rooms.get(asked.room_id)
            if (
                room is None
                or room.channel_id != channel.id
                or room.owner_account_id != account
                or room.visibility != RoomVisibility.OPEN
            ):
                raise _error(
                    422, "private_room", "only your own session, shared in this channel, is linked"
                )
        update = {field: getattr(asked, field) for field in asked.model_fields_set}
        return self.hub._json(self._keep(self._touched(task, account, **update)))

    async def story(self, request: Request) -> Response:
        """The work told in chapters: put by who took the task, read by every member."""
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, TaskStory) if request.method == "PUT" else None
        task, channel, _ = self._task(str(request.path_params["task"]), account)
        if asked is not None:
            self._writable(channel)
            if task.state not in AT_WORK:
                raise self._bad_state(task)
            if task.taken_by != account:
                raise _error(403, "forbidden", "only who took a task tells its work")
            self.stories[task.id] = asked
            # The task is as it was, but who reads it now has a story to read.
            self._emit(task)
        found = self.stories.get(task.id)
        if found is None:
            raise _error(404, "no_story", "this work was not told in chapters")
        return self.hub._json(found)

    async def act(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        self._required_key(request)
        token, previous = await self.hub._idempotent(request, account)
        if previous is not None:
            return previous
        asked = await self.hub._body(request, TeamTaskAction)
        # Nothing is awaited from here on, so of two who take a task at once the first has it.
        task, channel, member = self._task(str(request.path_params["task"]), account)
        self._writable(channel)
        return self.hub._remember(token, self._keep(self._apply(task, member, asked)), 200)

    # -- watches (ADR 0061) ----------------------------------------------------------------------

    def _manages(self, member: OrgMember) -> None:
        if member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise _error(403, "forbidden", "owner or admin role required")

    async def watched(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        channel, _ = self.hub._channel(str(request.path_params["channel"]), account)
        found = [watch for watch in self.watches.values() if watch.channel_id == channel.id]
        return self.hub._json(TaskWatchPage(items=tuple(sorted(found, key=lambda w: w.repo))))

    async def watch(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, TaskWatchPut)
        channel, member = self.hub._channel(str(request.path_params["channel"]), account)
        self._manages(member)
        self._writable(channel)
        self._check_repo(channel, asked.repo)
        known = next(
            (
                w
                for w in self.watches.values()
                if (w.channel_id, w.repo) == (channel.id, asked.repo)
            ),
            None,
        )
        watch = TaskWatch(
            id=self.hub._id("wat") if known is None else known.id,
            channel_id=channel.id,
            created_by=account,
            created_at=self.hub.clock() if known is None else known.created_at,
            heard_at=None if known is None else known.heard_at,
            **asked.model_dump(),
        )
        self.watches[watch.id] = watch
        hook = TaskWatchHook(
            url=f"http://hub.test/webhooks/github/{watch.id}",
            secret=self.secrets.setdefault(watch.id, secrets.token_hex(32)),
            events=("issues", "workflow_run"),
        )
        return self.hub._json(TaskWatchSaved(watch=watch, hook=hook))

    async def unwatch(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        watch = self.watches.get(str(request.path_params["watch"]))
        if watch is None:
            raise _error(404, "not_found", "watch not found")
        _, member = self.hub._channel(watch.channel_id, account)
        self._manages(member)
        del self.watches[watch.id]
        self.secrets.pop(watch.id, None)
        return Response(status_code=204)

    def suggest(self, watch_id: str, title: str, text: str, trigger: TaskTrigger) -> TeamTask:
        """What the real hub makes of an event. The fake is told of none by GitHub itself."""
        watch, now = self.watches[watch_id], self.hub.clock()
        self.watches[watch_id] = watch.model_copy(update={"heard_at": now})
        organization_id = self.hub.channels[watch.channel_id].organization_id
        number = self.numbers.get(organization_id, 0) + 1
        self.numbers[organization_id] = number
        return self._keep(
            TeamTask(
                id=self.hub._id("tsk"),
                organization_id=organization_id,
                channel_id=watch.channel_id,
                number=number,
                title=title,
                text=text,
                text_version=1,
                repo=watch.repo,
                state=TaskState.PROPOSED,
                shelf=TaskShelf.NOW,
                created_by=watch.created_by,
                written_by="agent",
                text_by=watch.created_by,
                trigger=trigger,
                created_at=now,
                updated_by=watch.created_by,
                updated_at=now,
            )
        )

    def channel_changed(self, channel: Channel) -> None:
        """A repository taken off the channel is watched no more."""
        repos = {repo.id for repo in channel.repos}
        for watch in list(self.watches.values()):
            if watch.channel_id == channel.id and watch.repo not in repos:
                del self.watches[watch.id]

    # -- rules -----------------------------------------------------------------------------------

    @staticmethod
    def _required_key(request: Request) -> None:
        if request.headers.get("idempotency-key") is None:
            raise _error(400, "idempotency_key_required", "send an Idempotency-Key")

    @staticmethod
    def _bad_state(task: TeamTask) -> Exception:
        return _error(409, "bad_state", f"a task that is {task.state.value} cannot do that")

    @staticmethod
    def _text_changed() -> Exception:
        return _error(409, "text_changed", "somebody changed the task: read it again first")

    def _touched(self, task: TeamTask, account: str, **update: object) -> TeamTask:
        now: datetime = self.hub.clock()
        return task.model_copy(update={**update, "updated_by": account, "updated_at": now})

    def _apply(self, task: TeamTask, member: OrgMember, act: TeamTaskAction) -> TeamTask:
        """The task after the action; raises when it does not fit the task or the person."""
        account, verb = member.account_id, act.verb
        handed = _handed(task, account)
        if verb == TaskVerb.TAKE and task.state in AT_WORK and not handed:
            raise _error(409, "already_taken", "somebody has taken this task")
        if task.state not in FROM[verb]:
            raise self._bad_state(task)
        if (task.archived_at is not None) != (verb == TaskVerb.RESTORE):
            raise _error(
                409,
                "bad_state",
                "bring the task back from the archive first"
                if task.archived_at is not None
                else "the task is not in the archive",
            )
        self._check_person(task, member, verb)
        no_offer: dict[str, object] = {"offered_to": None, "offered_by": None}
        free: dict[str, object] = {
            "taken_by": None,
            "reviewer": None,
            "room_id": None,
            "handoff": None,
            "shelf": TaskShelf.NOW,
        }
        now = self.hub.clock()
        update: dict[str, object]
        match verb:
            case TaskVerb.OPEN:
                update = {"state": TaskState.OPEN}
            case TaskVerb.OFFER:
                update = no_offer
                if act.to_account is not None:
                    self.hub._member(task.organization_id, act.to_account)
                    update = {
                        "offered_to": act.to_account,
                        "offered_by": account,
                        "shelf": TaskShelf.NOW,
                    }
            case TaskVerb.DECLINE if handed:
                update = {"handoff": None}
            case TaskVerb.DECLINE:
                update = {**no_offer, "shelf": TaskShelf.LATER}
            case TaskVerb.TAKE:
                if act.text_version != task.text_version:
                    raise self._text_changed()
                if handed and task.handoff is not None:
                    taken = task.handoff.model_copy(update={"waits": False})
                    update = {**_passed(task, account), "handoff": taken}
                elif self._unfinished(task.after):
                    raise _error(409, "waits", "a task before this one is not done yet")
                else:
                    update = {**no_offer, "state": TaskState.TAKEN, "taken_by": account}
            case TaskVerb.HAND_OVER:
                if act.to_account == account:
                    raise _error(422, "own_work", "hand it to a colleague, not to yourself")
                if act.to_account is not None:
                    self.hub._member(task.organization_id, act.to_account)
                handoff = TaskHandoff(
                    by=account,
                    to=act.to_account,
                    note=act.note or "",
                    files=act.files,
                    at=now,
                    waits=True,
                )
                update = {"handoff": handoff}
            case TaskVerb.KEEP:
                if task.handoff is None or not task.handoff.waits:
                    raise _error(409, "bad_state", "the task is not being handed over")
                update = {"handoff": None}
            case TaskVerb.TAKE_OVER:
                if act.text_version != task.text_version:
                    raise self._text_changed()
                update = {**_passed(task, account), "handoff": None}
            case TaskVerb.UNTAKE:
                if (
                    task.last_verb not in (TaskVerb.TAKE, TaskVerb.TAKE_OVER)
                    or task.last_by != account
                ):
                    raise _error(409, "bad_state", "that is not what was last done with the task")
                if task.last_from is None:
                    update = {**free, "state": TaskState.OPEN}
                else:
                    update = {"taken_by": task.last_from, "room_id": None}
                    if task.handoff is not None:
                        update["handoff"] = task.handoff.model_copy(update={"waits": True})
            case TaskVerb.GIVE_BACK:
                # The branch stays: whoever takes it next goes on from what was pushed.
                whose = None if task.taken_by == account else task.taken_by
                update = {**free, "state": TaskState.OPEN, "last_from": whose}
            case TaskVerb.REVIEW:
                if task.repo is not None and task.branch is None and task.pull_request is None:
                    raise _error(409, "nothing_to_review", "link a branch or a pull request first")
                update = {"state": TaskState.REVIEW}
            case TaskVerb.ASK_REVIEW:
                if act.to_account == account:
                    raise _error(422, "own_work", "ask a colleague, not yourself")
                if act.to_account is not None:
                    self.hub._member(task.organization_id, act.to_account)
                # Part of sending the work, which was told already.
                return self._touched(task, account, reviewer=act.to_account)
            case TaskVerb.REVIEWED:
                update = {"reviewer": None}
            case TaskVerb.RESUME:
                update = {"state": TaskState.TAKEN, "reviewer": None}
            case TaskVerb.DONE:
                update = {**no_offer, "state": TaskState.DONE, "reviewer": None, "handoff": None}
            case TaskVerb.DROP:
                update = {**no_offer, "state": TaskState.DROPPED, "reviewer": None}
                update["handoff"] = None
            case TaskVerb.REOPEN:
                update = {**free, "state": TaskState.OPEN}
            case TaskVerb.MOVE:
                # What is put by is offered to nobody.
                update = {**(no_offer if act.shelf == TaskShelf.LATER else {}), "shelf": act.shelf}
            case TaskVerb.ARCHIVE:
                update = {
                    **no_offer,
                    "shelf": TaskShelf.LATER,
                    "archived_at": self.hub.clock(),
                }
            case TaskVerb.RESTORE:
                update = {"archived_at": None}
        last = {"last_verb": verb, "last_by": account, "last_at": now, "last_from": None}
        return self._touched(task, account, **{**last, **update})

    @staticmethod
    def _check_person(task: TeamTask, member: OrgMember, verb: TaskVerb) -> None:
        account = member.account_id
        admin = member.role in (OrgRole.OWNER, OrgRole.ADMIN)
        if verb == TaskVerb.DECLINE and _asked_of(task) != account:
            raise _error(403, "forbidden", "only who a task is offered to declines it")
        if verb == TaskVerb.REVIEWED and task.reviewer != account:
            raise _error(403, "forbidden", "only who was asked to look at a task says they did")
        own = (
            TaskVerb.REVIEW,
            TaskVerb.ASK_REVIEW,
            TaskVerb.RESUME,
            TaskVerb.HAND_OVER,
            TaskVerb.KEEP,
            TaskVerb.UNTAKE,
        )
        if verb in own and task.taken_by != account:
            raise _error(403, "forbidden", "only who took a task does that")
        if verb == TaskVerb.GIVE_BACK and task.taken_by != account and not admin:
            raise _error(403, "forbidden", "only who took a task or an admin gives it back")
        if verb == TaskVerb.TAKE_OVER:
            if not admin:
                raise _error(403, "forbidden", "only an admin takes a task from who has it")
            if task.taken_by == account:
                raise _error(409, "already_taken", "you have this task")
        may_drop = admin or _suggested(task) or account in (task.created_by, task.taken_by)
        if verb == TaskVerb.DROP and not may_drop:
            raise _error(403, "forbidden", "only its author, who took it or an admin drops a task")

    # -- files -----------------------------------------------------------------------------------

    def holds(self, attachment_id: str) -> bool:
        """Whether a task has the file: then every member of the organization opens it."""
        return any(held.file.id == attachment_id for t in self.tasks.values() for held in t.files)

    def _files(
        self, channel: Channel, account: str, asked: Iterable[TeamTaskFileAdd]
    ) -> tuple[TeamTaskFile, ...]:
        """The uploads somebody puts on a task: their own, in its channel, and nowhere else yet."""
        chat = self.hub.chat
        files: list[TeamTaskFile] = []
        for one in asked:
            found = chat.files.get(one.id)
            if found is None or found[0].channel_id != channel.id or found[2] != account:
                raise _error(422, "bad_attachment", "attach what you uploaded to this channel")
            if chat.opened(one.id) or any(one.id == held.file.id for held in files):
                raise _error(409, "attachment_sent", "that attachment is used already")
            files.append(
                TeamTaskFile(
                    file=found[0], added_by=account, made_by=one.made_by, added_at=self.hub.clock()
                )
            )
        return tuple(files)

    async def add_file(self, request: Request) -> Response:
        """Any member adds one, as they edit the text, until the task is closed."""
        account, _, _ = await self.hub._identity(request)
        asked = await self.hub._body(request, TeamTaskFileAdd)
        task, channel, _ = self._task(str(request.path_params["task"]), account)
        if any(held.file.id == asked.id and held.added_by == account for held in task.files):
            return self.hub._json(self._view(task))  # Sent again: the first answer was lost.
        self._writable(channel)
        if task.state in CLOSED:
            raise self._bad_state(task)
        files = (*task.files, *self._files(channel, account, (asked,)))
        if len(files) > TASK_FILES_MAX:
            raise _error(409, "too_many_files", f"a task holds at most {TASK_FILES_MAX} files")
        return self.hub._json(self._keep(self._touched(task, account, files=files)))

    async def remove_file(self, request: Request) -> Response:
        """It is gone for good, so not everybody may: who added it, who wrote the task, an admin."""
        account, _, _ = await self.hub._identity(request)
        task, channel, member = self._task(str(request.path_params["task"]), account)
        file_id = str(request.path_params["file"])
        held = next((held for held in task.files if held.file.id == file_id), None)
        if held is None:
            raise _error(404, "not_found", "the task has no such file")
        self._writable(channel)
        admin = member.role in (OrgRole.OWNER, OrgRole.ADMIN)
        if account not in (held.added_by, task.created_by) and not admin:
            raise _error(
                403, "forbidden", "only who added a file, the author or an admin does that"
            )
        if task.state in CLOSED:
            raise self._bad_state(task)
        files = tuple(other for other in task.files if other is not held)
        changed = self._keep(self._touched(task, account, files=files))
        self.hub.chat.release([file_id])
        return self.hub._json(changed)

    # -- the end of things -----------------------------------------------------------------------

    def forget_member(self, organization_id: str, account: str) -> None:
        """What a person who leaves had taken is free again, and what was offered to them too."""
        for task in list(self.tasks.values()):
            if task.organization_id != organization_id:
                continue
            update: dict[str, object] = {}
            if task.offered_to == account:
                update |= {"offered_to": None, "offered_by": None}
            if task.reviewer == account:
                update |= {"reviewer": None}
            if task.handoff is not None and task.handoff.waits and task.handoff.to == account:
                update |= {"handoff": None}
            if task.taken_by == account and task.state in AT_WORK:
                update |= {
                    "state": TaskState.OPEN,
                    "shelf": TaskShelf.NOW,
                    "taken_by": None,
                    "reviewer": None,
                    "room_id": None,
                    "handoff": None,
                }
            if update:
                self._keep(task.model_copy(update=update))

    def forget_organization(self, organization_id: str) -> None:
        for task in [t for t in self.tasks.values() if t.organization_id == organization_id]:
            del self.tasks[task.id]
            self.stories.pop(task.id, None)
        self.numbers.pop(organization_id, None)
        for watch in list(self.watches.values()):
            if self.hub.channels[watch.channel_id].organization_id == organization_id:
                del self.watches[watch.id]

    def routes(self) -> list[Route]:
        return [
            Route("/v1/channels/{channel}/tasks", self.listed, methods=["GET"]),
            Route("/v1/channels/{channel}/tasks", self.create, methods=["POST"]),
            Route("/v1/tasks/inbox", self.inbox, methods=["GET"]),
            Route("/v1/tasks/{task}", self.read, methods=["GET"]),
            Route("/v1/tasks/{task}", self.update, methods=["PATCH"]),
            Route("/v1/tasks/{task}/links", self.link, methods=["PATCH"]),
            Route("/v1/tasks/{task}/actions", self.act, methods=["POST"]),
            Route("/v1/tasks/{task}/story", self.story, methods=["GET", "PUT"]),
            Route("/v1/tasks/{task}/files", self.add_file, methods=["POST"]),
            Route("/v1/tasks/{task}/files/{file}", self.remove_file, methods=["DELETE"]),
            Route("/v1/channels/{channel}/watches", self.watched, methods=["GET"]),
            Route("/v1/channels/{channel}/watches", self.watch, methods=["PUT"]),
            Route("/v1/watches/{watch}", self.unwatch, methods=["DELETE"]),
        ]
