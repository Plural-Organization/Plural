"""`ask_session`: the agent asks another session of the organization (ADR 0032). Aigerim's
session works on the frontend repo, Tamirlan's on the backend; one agent asks the other what only
it knows (its repo, its history), or hands it work there, and gets its answer back. The ask lands
in the owner's inbox (ADR 0026), who decides what to do with it, and its own rules apply to
anything their agent does."""

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Final, Protocol

from pydantic import Field, JsonValue

from plural.agent.providers.base import ToolSchema
from plural.agent.tools.base import (
    PreparedCall,
    ToolArgs,
    ToolCtx,
    ToolError,
    ToolResult,
    args_schema,
)
from plural.agent.tools.truncation import truncate_head
from plural.protocol.models import ToolRisk

ASK_SESSION_TOOL: Final = "ask_session"
MAX_ASK: Final = 8000


@dataclass(frozen=True, slots=True)
class OrgSession:
    room: str
    owner: str
    repo: str
    title: str | None
    agent: str | None
    status: str
    # Where an ask goes when the hub has an inbox: the owner's account, in this organization.
    owner_account: str = ""
    organization: str = ""

    @property
    def label(self) -> str:
        """How the agent names it: whose session, on which repo."""
        return f"{self.owner}/{self.repo}"


class NoAnswer(Exception):
    """The ask ended without an answer; the message says why, for the agent."""


class SessionsDesk(Protocol):
    def known(self) -> tuple[OrgSession, ...]: ...

    async def refresh(self) -> tuple[OrgSession, ...]: ...

    async def ask(
        self, session: OrgSession, text: str, emit: Callable[[str], None], cancel: asyncio.Event
    ) -> str: ...


class AskSessionArgs(ToolArgs):
    session: str = Field(description="The session to ask, as owner/repo.")
    request: str = Field(
        min_length=1,
        max_length=MAX_ASK,
        description=(
            "What you need from that session's agent: a question about its code, or work to do "
            "there. Self-contained: it does not see this conversation."
        ),
    )


class AskSessionTool:
    def __init__(self, desk: SessionsDesk) -> None:
        self._desk = desk

    @property
    def name(self) -> str:
        return ASK_SESSION_TOOL

    def schema(self) -> ToolSchema:
        sessions = self._desk.known()
        parameters = args_schema(AskSessionArgs)
        if sessions:
            parameters["properties"]["session"]["enum"] = [item.label for item in sessions]
        listed = "; ".join(
            f"{item.label}"
            + (f" ({item.title})" if item.title else "")
            + (f", {item.agent}" if item.agent else "")
            + f", {item.status}"
            for item in sessions
        )
        return ToolSchema(
            name=ASK_SESSION_TOOL,
            description=(
                "Ask another session of your organization: a colleague's agent working in its own "
                "repository, with its own history. Use it for what only that side knows or can "
                "change, such as the backend's API contract when you work on the frontend, or a "
                "change you need made in their repo. It lands in their inbox: they choose when and "
                "how to answer, so the answer can take a while, and their rules apply to what "
                "their agent does. You get what they answer, and this run waits for it. If the "
                "answer is not needed now, or the person's session is not running, use "
                "ask_colleague instead: it goes to their inbox and nothing waits. "
                f"Sessions now: {listed or 'none of your organization is running one'}."
            ),
            parameters=parameters,
        )

    def prepare(self, raw: Mapping[str, JsonValue]) -> PreparedCall:
        args = AskSessionArgs.model_validate(raw)
        return PreparedCall(
            name=ASK_SESSION_TOOL,
            # What it asks leaves this session for someone else's, so the host decides.
            risk=ToolRisk.EXEC,
            subject=f"{args.session}: {' '.join(args.request.split())[:120]}",
            execute=lambda ctx: self._find_and_run(args.session, args.request, ctx),
        )

    async def _find_and_run(self, label: str, request: str, ctx: ToolCtx) -> ToolResult:
        found = next((item for item in self._desk.known() if item.label == label), None)
        if found is None:
            # The list may be older than the session; look again before giving up.
            found = next((item for item in await self._desk.refresh() if item.label == label), None)
        if found is None:
            listed = ", ".join(item.label for item in self._desk.known()) or "none running"
            raise ToolError(
                f"no session {label} in your organization; running: {listed}. To reach a person "
                "whose session is not running, use ask_colleague with their name: it goes to their "
                "inbox and nothing waits for them (kind handoff asks them to hand their work over)"
            )
        return await self._run(found, request, ctx)

    async def _run(self, session: OrgSession, request: str, ctx: ToolCtx) -> ToolResult:
        ctx.emit(f"{session.owner}'s session · {session.repo}\n")
        try:
            answer = await self._desk.ask(session, request, ctx.emit, ctx.cancel or asyncio.Event())
        except NoAnswer as reason:
            raise ToolError(str(reason)) from None
        return ToolResult(truncate_head(answer) + f"\n\n[{session.owner} · {session.repo}]")
