"""How a task's pull request stands on GitHub (ADR 0058), read with the person's own `gh`: whether
it is merged, which of its checks failed and with what output, and what reviewers wrote and nobody
resolved. All it writes is the remarks a person gave on somebody else's work. What it returns was
written by others: the app shows it, and sends it to an agent only as something quoted."""

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Final, Literal

import structlog
from pydantic import AliasPath, BaseModel, Field, ValidationError

URL: Final = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/([1-9][0-9]{0,9})", re.ASCII)
MAX_LOGS: Final = 3
LOG_CHARS: Final = 8_000
TEXT_CHARS: Final = 4_000
# What a check that ended may have ended as without anything to repair.
_FINE: Final = frozenset({"SUCCESS", "NEUTRAL", "SKIPPED"})
# No change is at fault here: somebody stopped it, it went stale, or a person has to act.
_NOT_OURS: Final = frozenset({"CANCELLED", "STALE", "ACTION_REQUIRED"})
_STAMP: Final = re.compile(r"^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?", re.MULTILINE)
_ESCAPES: Final = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")

QUERY: Final = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state
      headRefOid
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        ... on CheckRun {
          name status conclusion detailsUrl databaseId
          checkSuite { app { slug } }
        }
        ... on StatusContext { context state targetUrl }
      } } } } } }
      reviewThreads(first: 100) { nodes {
        id isResolved path line
        comments(last: 1) { nodes { author { login } body url viewerDidAuthor } }
      } }
      latestOpinionatedReviews(first: 20) { nodes {
        id state author { login } body url
      } }
    }
  }
}
"""

type Gh = Callable[..., Awaitable[tuple[int, str, str] | None]]

log = structlog.get_logger(__name__)


class _Author(BaseModel):
    login: str


class _Check(BaseModel):
    """A check run, or the older commit status, which has `context`, `state` and `targetUrl`."""

    name: str | None = None
    status: str | None = None
    conclusion: str | None = None
    details: str | None = Field(None, alias="detailsUrl")
    number: int | None = Field(None, alias="databaseId")
    app: str | None = Field(None, validation_alias=AliasPath("checkSuite", "app", "slug"))
    context: str | None = None
    state: str | None = None
    target: str | None = Field(None, alias="targetUrl")

    @property
    def outcome(self) -> Literal["running", "failed", "other"]:
        if self.context is not None:
            if self.state in ("PENDING", "EXPECTED"):
                return "running"
            return "failed" if self.state in ("FAILURE", "ERROR") else "other"
        if self.status != "COMPLETED":
            return "running"
        return "other" if self.conclusion in _FINE | _NOT_OURS else "failed"


class _Comment(BaseModel):
    # Null for an account that is gone.
    author: _Author | None = None
    body: str
    url: str
    mine: bool = Field(False, alias="viewerDidAuthor")


class _Nodes[T: BaseModel](BaseModel):
    nodes: list[T]


class _Thread(BaseModel):
    id: str
    resolved: bool = Field(alias="isResolved")
    path: str
    line: int | None = None
    comments: _Nodes[_Comment]


class _Review(BaseModel):
    id: str
    state: str
    author: _Author | None = None
    body: str
    url: str


class _Rollup(BaseModel):
    contexts: _Nodes[_Check]


class _Commit(BaseModel):
    rollup: _Rollup | None = Field(None, validation_alias=AliasPath("commit", "statusCheckRollup"))


class _Pull(BaseModel):
    state: Literal["OPEN", "CLOSED", "MERGED"]
    head: str = Field(alias="headRefOid")
    commits: _Nodes[_Commit]
    threads: _Nodes[_Thread] = Field(alias="reviewThreads")
    reviews: _Nodes[_Review] = Field(alias="latestOpinionatedReviews")


class _Answer(BaseModel):
    pull: _Pull | None = Field(
        None, validation_alias=AliasPath("data", "repository", "pullRequest")
    )


class Remark(BaseModel):
    """What a reviewer wrote and nobody resolved; the last words of a thread."""

    id: str
    author: str
    text: str
    url: str
    path: str | None = None
    line: int | None = None


class FailedCheck(BaseModel):
    name: str
    url: str | None = None


class Failure(FailedCheck):
    output: str | None = None
    """The end of its log; None for a check that keeps it elsewhere."""


class LineRemark(BaseModel):
    """What the person says about a line of the change; `old` is one that was removed."""

    path: str = Field(min_length=1, max_length=1_000)
    line: int = Field(ge=1)
    old: bool = False
    text: str = Field(min_length=1, max_length=TEXT_CHARS, pattern=r"\S")


class _Reviewed(BaseModel):
    url: str = Field(alias="html_url")


class PullStanding(BaseModel):
    url: str
    number: int
    state: Literal["open", "closed", "merged"]
    head: str
    checks: Literal["none", "running", "failed", "passed"]
    """`failed` as soon as nothing runs any more: until then there may be more to repair."""
    failed: tuple[FailedCheck, ...] = ()
    remarks: tuple[Remark, ...] = ()


@dataclass(frozen=True, slots=True)
class Pull:
    repo: str
    number: int

    @classmethod
    def of(cls, url: str | None, repo_id: str | None) -> "Pull | None":
        """None unless the link is to a pull request of the task's own repository on GitHub."""
        found = None if url is None else URL.fullmatch(url)
        if found is None or f"github.com/{found[1]}".lower() != (repo_id or "").lower():
            return None
        return cls(found[1], int(found[2]))

    @property
    def url(self) -> str:
        return f"https://github.com/{self.repo}/pull/{self.number}"


async def _read(gh: Gh, pull: Pull) -> _Pull | None:
    owner, name = pull.repo.split("/")
    asked = ("-f", f"owner={owner}", "-f", f"name={name}", "-F", f"number={pull.number}")
    answer = await gh("api", "graphql", "-f", f"query={QUERY}", *asked)
    if answer is None or answer[0] != 0:
        return None
    try:
        return _Answer.model_validate_json(answer[1]).pull
    except ValidationError as error:
        log.warning("daemon.pull_request_unread", errors=error.error_count())
        return None


def _checks(pull: _Pull) -> list[_Check]:
    return [
        check
        for commit in pull.commits.nodes
        if commit.rollup is not None
        for check in commit.rollup.contexts.nodes
    ]


def _failed(check: _Check) -> FailedCheck:
    return FailedCheck(
        name=check.name or check.context or "check", url=check.details or check.target
    )


def _remarks(pull: _Pull) -> tuple[Remark, ...]:
    def who(author: _Author | None) -> str:
        return "ghost" if author is None else author.login

    changes = [
        Remark(id=r.id, author=who(r.author), text=r.body[:TEXT_CHARS], url=r.url)
        for r in pull.reviews.nodes
        if r.state == "CHANGES_REQUESTED" and r.body.strip()
    ]
    # A thread whose last word is the person's own waits for the other side.
    threads = [
        Remark(
            id=thread.id,
            author=who(last.author),
            text=last.body[:TEXT_CHARS],
            url=last.url,
            path=thread.path,
            line=thread.line,
        )
        for thread in pull.threads.nodes
        if not thread.resolved
        for last in thread.comments.nodes
        if not last.mine
    ]
    return (*changes, *threads)


async def standing(gh: Gh, pull: Pull) -> PullStanding | None:
    """None when `gh` is not there, not signed in, or GitHub did not answer."""
    found = await _read(gh, pull)
    if found is None:
        return None
    checks = _checks(found)
    outcomes = {check.outcome for check in checks}
    return PullStanding(
        url=pull.url,
        number=pull.number,
        state=found.state.lower(),  # pyright: ignore[reportArgumentType]
        head=found.head,
        checks="none"
        if not checks
        else "running"
        if "running" in outcomes
        else "failed"
        if "failed" in outcomes
        else "passed",
        failed=tuple(_failed(check) for check in checks if check.outcome == "failed"),
        remarks=_remarks(found) if found.state == "OPEN" else (),
    )


async def remark(gh: Gh, pull: Pull, head: str, remarks: tuple[LineRemark, ...]) -> str | None:
    """Puts the remarks on the pull request as one review, and says where it is. It neither
    approves nor requests changes: that would hold up the merge until the person came back."""
    fields = ["-f", "event=COMMENT", "-f", f"commit_id={head}"]
    for each in remarks:
        # A field that comes again begins the next comment. `-f` takes a value as it is.
        fields += ["-f", f"comments[][path]={each.path}", "-F", f"comments[][line]={each.line}"]
        fields += ["-f", f"comments[][side]={'LEFT' if each.old else 'RIGHT'}"]
        fields += ["-f", f"comments[][body]={each.text}"]
    path = f"repos/{pull.repo}/pulls/{pull.number}/reviews"
    answer = await gh("api", "--method", "POST", path, *fields)
    if answer is None or answer[0] != 0:
        return None
    try:
        return _Reviewed.model_validate_json(answer[1]).url
    except ValidationError:
        return pull.url


def tail(text: str) -> str:
    """The end of a log, without its time stamps and colours."""
    return _ESCAPES.sub("", _STAMP.sub("", text)).strip()[-LOG_CHARS:]


async def failures(gh: Gh, pull: Pull) -> list[Failure] | None:
    """The checks that failed, the first few with the end of their log."""
    found = await _read(gh, pull)
    if found is None:
        return None
    told: list[Failure] = []
    for check in (check for check in _checks(found) if check.outcome == "failed"):
        output = None
        # Only GitHub's own runner keeps its logs there, under the number of the check.
        if len(told) < MAX_LOGS and check.app == "github-actions" and check.number is not None:
            answer = await gh("api", f"repos/{pull.repo}/actions/jobs/{check.number}/logs")
            output = tail(answer[1]) if answer is not None and answer[0] == 0 else None
        told.append(Failure(**_failed(check).model_dump(), output=output or None))
    return told
