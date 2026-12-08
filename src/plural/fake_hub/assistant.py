# pyright: reportPrivateUsage=false
"""Plural in the chat (plan stage 4.1, ADR 0032): mentioned in a channel, a topic or a direct
chat, the hub asks the organization's model and answers in the same place.

It reads the thread (a topic's messages and the channel's last ones), the pinned context of the
organization and the channel, searches the rest of the context, and calls the channel's shared
connectors. The answer names what it rests on: the messages and pages it cites, the connector
calls it made.
"""

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable
from typing import TYPE_CHECKING, Any, Final

import structlog
from pydantic import JsonValue
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from plural.agent.providers.base import (
    LlmEvent,
    LlmMessage,
    LLMProvider,
    LlmRequest,
    NativeContent,
    NativeReady,
    ProviderError,
    TextDelta,
    ToolCallReady,
    ToolCallRequest,
    ToolSchema,
)
from plural.protocol.hub import (
    PLURAL_ACCOUNT,
    AssistantProvider,
    Channel,
    ChatMessage,
    ConnectorCall,
    ContextEntry,
    ContextStatus,
    Ground,
    GroundKind,
    MessageCreate,
    OrgAssistant,
    OrgAssistantUpdate,
    OrgRole,
    Topic,
    TypingEvent,
)

if TYPE_CHECKING:
    from plural.fake_hub.app import FakeHub

log = structlog.get_logger(__name__)

# The organization's settings and key in, the model to ask out; None when there is none.
Brain = Callable[[OrgAssistant, str | None], LLMProvider | None]

THREAD: Final = 50
STEPS: Final = 8
TOOL_CHARS: Final = 8_000
BODY_MAX: Final = 4000
CITE = re.compile(r"\s?\[(m|c):([a-z]+_[A-Za-z0-9]+)\]")

SYSTEM = """You are Plural, the assistant of the {organization} team, answering in their chat.
Someone mentioned you in {where}. Answer them there: short, plain, in the language they wrote in.

Use what the team has written down before guessing. Pinned context of the organization and the
channel is below; search the rest with context_search and open a page with read_context. Tools
named connector__tool reach the team's services.

Cite what you rest on right after the claim: [m:<message id>] for a message of the chat,
[c:<page id>] for a context page. Cite only ids you were shown. If you do not know, say so.

# Pinned context
{pinned}"""

LOOK_UP: Final = (
    ToolSchema(
        name="context_search",
        description="Search the organization's and this channel's context pages.",
        parameters={
            "type": "object",
            "properties": {"query": {"type": "string", "description": "Words to look for"}},
            "required": ["query"],
        },
    ),
    ToolSchema(
        name="read_context",
        description="Read one context page in whole, by its id.",
        parameters={
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    ),
)


def default_brain(settings: OrgAssistant, key: str | None) -> LLMProvider | None:
    """The organization's own model when it has a key; on the fake, a scripted one without."""
    if key and settings.provider == AssistantProvider.ANTHROPIC:
        from plural.agent.providers.api.anthropic import adapter as anthropic_api
        from plural.agent.providers.api.anthropic.adapter import AnthropicProvider

        return AnthropicProvider(
            api_key=key,
            model=settings.model or anthropic_api.DEFAULT_MODEL,
            max_tokens=anthropic_api.DEFAULT_MAX_TOKENS,
        )
    if key and settings.provider == AssistantProvider.OPENAI and settings.model:
        from plural.agent.providers.api.openai_compat.adapter import OpenAIProvider

        return OpenAIProvider(api_key=key, model=settings.model)
    return ScriptedPlural()


class ScriptedPlural:
    """Plural without a model, for the fake hub: it searches the context for the question and
    answers with the best page, so the whole path can be tried."""

    async def stream(
        self, request: LlmRequest, *, cancel: asyncio.Event
    ) -> AsyncIterator[LlmEvent]:
        last = request.messages[-1]
        if last.role != "tool":
            question = re.sub(r"@\S+", "", last.content.rsplit("\n", 1)[-1]).strip()
            call = ToolCallRequest(id="s1", name="context_search", args={"query": question})
            yield ToolCallReady(call=call)
            return
        hits = json.loads(last.content or "[]")
        if not hits:
            yield TextDelta(text="I found nothing about it in the team's context.")
            return
        best = hits[0]
        yield TextDelta(text=f"From “{best['title']}”: {best['snippet']} [c:{best['id']}]")


class Assistant:
    def __init__(self, hub: "FakeHub", brain: Brain = default_brain) -> None:
        self.hub = hub
        self.brain = brain
        self.settings: dict[str, OrgAssistant] = {}
        self.keys: dict[str, str] = {}
        self.running: set[asyncio.Task[None]] = set()

    def _error(self, status: int, code: str, message: str) -> Exception:
        from plural.fake_hub.app import FakeHubError

        return FakeHubError(status, code, message)

    def of(self, organization_id: str) -> OrgAssistant:
        return self.settings.get(organization_id) or OrgAssistant(organization_id=organization_id)

    def forget_organization(self, organization_id: str) -> None:
        self.settings.pop(organization_id, None)
        self.keys.pop(organization_id, None)

    # -- settings --------------------------------------------------------------------------------

    async def get(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        self.hub._member(organization_id, account)
        return self.hub._json(self.of(organization_id))

    async def update(self, request: Request) -> Response:
        account, _, _ = await self.hub._identity(request)
        organization_id = str(request.path_params["organization"])
        member = self.hub._member(organization_id, account)
        if member.role not in (OrgRole.OWNER, OrgRole.ADMIN):
            raise self._error(403, "forbidden", "owners and admins set up Plural")
        asked = await self.hub._body(request, OrgAssistantUpdate)
        change: dict[str, Any] = {
            name: value
            for name, value in asked.model_dump(exclude_unset=True).items()
            if name != "api_key"
        }
        if asked.api_key is not None:
            if asked.api_key.strip():
                self.keys[organization_id] = asked.api_key.strip()
            else:
                self.keys.pop(organization_id, None)
        settings = self.of(organization_id).model_copy(
            update={
                **change,
                "has_key": organization_id in self.keys,
                "updated_at": self.hub.clock(),
            }
        )
        self.settings[organization_id] = settings
        return self.hub._json(settings)

    # -- answering -------------------------------------------------------------------------------

    def mentioned(self, channel: Channel, topic: Topic | None, message: ChatMessage) -> None:
        if not self.of(channel.organization_id).enabled:
            return
        task = asyncio.get_running_loop().create_task(self._answer(channel, topic, message))
        self.running.add(task)
        task.add_done_callback(self.running.discard)

    async def idle(self) -> None:
        while self.running:
            await asyncio.gather(*self.running, return_exceptions=True)

    def _name(self, account: str) -> str:
        if account == PLURAL_ACCOUNT:
            return "Plural"
        return self.hub.chat.profile(account).display_name

    def _thread(self, channel: Channel, topic: Topic | None) -> list[ChatMessage]:
        chat = self.hub.chat
        shown: list[str] = []
        if topic is not None:
            shown += chat.threads.get((channel.id, None), [])[-THREAD:]
            shown += chat.threads.get((channel.id, topic.id), [])[-THREAD:]
        else:
            shown += chat.threads.get((channel.id, None), [])[-THREAD:]
        return [chat.messages[i] for i in dict.fromkeys(shown) if not chat.messages[i].deleted_at]

    def _pinned(self, channel: Channel) -> list[ContextEntry]:
        return [
            entry
            for entry in self.hub.context.entries.values()
            if entry.organization_id == channel.organization_id
            and entry.channel_id in (None, channel.id)
            and entry.pinned
            and entry.status == ContextStatus.ACTIVE
        ][:50]

    def _connectors(self, channel: Channel) -> list[Any]:
        found = self.hub.connectors
        return [
            found.connectors[i]
            for i in found.enabled.get(channel.id, [])
            if i in found.connectors and found.connectors[i].owner_account_id is None
        ]

    async def _tools(self, channel: Channel) -> tuple[list[ToolSchema], dict[str, tuple[Any, str]]]:
        schemas = list(LOOK_UP)
        reach: dict[str, tuple[Any, str]] = {}
        for connector in self._connectors(channel):
            try:
                listing = await self.hub.connectors._listing(connector)
            except Exception:
                continue
            for tool in listing:
                name = f"{connector.name}__{tool.name}"[:64]
                reach[name] = (connector, tool.name)
                schemas.append(
                    ToolSchema(
                        name=name,
                        description=(tool.description or tool.name)[:1024],
                        parameters=tool.input_schema or {"type": "object"},
                    )
                )
        return schemas, reach

    def _typing(self, channel: Channel, topic: Topic | None) -> None:
        self.hub.chat._say(
            channel,
            TypingEvent(
                account_id=PLURAL_ACCOUNT,
                channel_id=channel.id,
                topic_id=topic.id if topic else None,
                until=self.hub.chat._now() + _typing_for(),
            ),
        )

    async def _keep_typing(self, channel: Channel, topic: Topic | None) -> None:
        while True:
            self._typing(channel, topic)
            await asyncio.sleep(_typing_for().total_seconds() * 0.6)

    async def _answer(self, channel: Channel, topic: Topic | None, asked: ChatMessage) -> None:
        typing = asyncio.get_running_loop().create_task(self._keep_typing(channel, topic))
        grounds: list[Ground] = []
        try:
            text = await self._think(channel, topic, asked, grounds)
        except ProviderError as error:
            text = f"I could not answer: {error}"
        except Exception:
            log.exception("assistant.failed", channel=channel.id)
            text = "I could not answer: something went wrong on Plural's side."
        finally:
            typing.cancel()
        body, cited = self._cite(text, channel)
        self.hub.chat._post(
            channel,
            topic,
            PLURAL_ACCOUNT,
            MessageCreate(body=body[:BODY_MAX] or "…", reply_to=asked.id),
            grounds=tuple([*cited, *grounds][:30]),
        )

    def _cite(self, text: str, channel: Channel) -> tuple[str, list[Ground]]:
        chat = self.hub.chat
        pages = self.hub.context.entries
        cited: dict[str, Ground] = {}
        for kind, ref in CITE.findall(text):
            if ref in cited:
                continue
            if kind == "m" and (message := chat.messages.get(ref)) is not None:
                if message.channel_id == channel.id:
                    label = f"{self._name(message.author_account_id)}: {message.body}"
                    cited[ref] = Ground(kind=GroundKind.MESSAGE, id=ref, label=label[:200])
            elif (
                kind == "c"
                and (page := pages.get(ref)) is not None
                and page.organization_id == channel.organization_id
                and page.channel_id in (None, channel.id)
            ):
                cited[ref] = Ground(kind=GroundKind.CONTEXT, id=ref, label=page.title[:200])
        return CITE.sub("", text).strip(), list(cited.values())

    async def _think(
        self, channel: Channel, topic: Topic | None, asked: ChatMessage, grounds: list[Ground]
    ) -> str:
        settings = self.of(channel.organization_id)
        brain = self.brain(settings, self.keys.get(channel.organization_id))
        if brain is None:
            return (
                "I am not set up in this organization yet: an owner or admin adds a model key "
                "in the organization's settings."
            )
        organization = self.hub.organizations[channel.organization_id].name
        direct = channel.id in self.hub.chat.conversations
        where = "a direct chat" if direct else f"#{channel.name}"
        if topic is not None:
            where += f", topic “{topic.title}”"
        pinned = "\n\n".join(
            f"[c:{entry.id}] {entry.title}\n{entry.body[:4000]}" for entry in self._pinned(channel)
        )
        system = SYSTEM.format(organization=organization, where=where, pinned=pinned or "(none)")
        transcript = "\n".join(
            f"[m:{m.id}] {self._name(m.author_account_id)}: {m.body}"
            for m in self._thread(channel, topic)
        )
        question = f"{self._name(asked.author_account_id)} asks: {asked.body}"
        messages: list[LlmMessage] = [
            LlmMessage(role="user", content=f"The chat so far:\n{transcript}\n\n{question}")
        ]
        schemas, reach = await self._tools(channel)
        for _ in range(STEPS):
            text, calls, native = await self._turn(brain, system, messages, schemas)
            messages.append(
                LlmMessage(role="assistant", content=text, tool_calls=tuple(calls), native=native)
            )
            if not calls:
                return text
            for call in calls:
                result, failed = await self._use(call, channel, asked, reach, grounds)
                messages.append(
                    LlmMessage(
                        role="tool",
                        content=result[:TOOL_CHARS],
                        tool_call_id=call.id,
                        is_error=failed,
                    )
                )
        return "I looked for too long without an answer; ask me more narrowly."

    async def _turn(
        self,
        brain: LLMProvider,
        system: str,
        messages: list[LlmMessage],
        schemas: list[ToolSchema],
    ) -> tuple[str, list[ToolCallRequest], NativeContent | None]:
        text: list[str] = []
        calls: list[ToolCallRequest] = []
        native: NativeContent | None = None
        request = LlmRequest(system=system, messages=tuple(messages), tools=tuple(schemas))
        async for event in brain.stream(request, cancel=asyncio.Event()):
            if isinstance(event, TextDelta):
                text.append(event.text)
            elif isinstance(event, ToolCallReady):
                calls.append(event.call)
            elif isinstance(event, NativeReady):
                native = event.content
        return "".join(text), calls, native

    async def _use(
        self,
        call: ToolCallRequest,
        channel: Channel,
        asked: ChatMessage,
        reach: dict[str, tuple[Any, str]],
        grounds: list[Ground],
    ) -> tuple[str, bool]:
        args: dict[str, JsonValue] = call.args
        if call.name == "context_search":
            query = str(args.get("query", ""))
            try:
                hits = self.hub.context._hits(channel.organization_id, channel.id, query).items
            except Exception as error:
                return str(error), True
            found = [
                {"id": hit.entry.id, "title": hit.entry.title, "snippet": hit.snippet}
                for hit in hits
            ]
            return json.dumps(found, ensure_ascii=False), False
        if call.name == "read_context":
            page = self.hub.context.entries.get(str(args.get("id", "")))
            if (
                page is None
                or page.organization_id != channel.organization_id
                or page.channel_id not in (None, channel.id)
                or page.status != ContextStatus.ACTIVE
            ):
                return "no such page", True
            return f"{page.title}\n\n{page.body}", False
        if call.name in reach:
            connector, tool = reach[call.name]
            found = self.hub.connectors
            request = ConnectorCall(
                connector_id=connector.id,
                tool=tool,
                arguments=args,
                on_behalf=asked.author_account_id,
            )
            where = (channel.id, None, asked.author_account_id)
            try:
                text, failed = await found.upstream.call(
                    connector.url, found.keys.get(connector.id), tool, args
                )
            except Exception as error:
                found._record(connector, request, where, ok=False)
                return f"{connector.title}: {error}", True
            found._record(connector, request, where, ok=not failed)
            label = f"{connector.title} · {tool}"
            grounds.append(Ground(kind=GroundKind.CONNECTOR, id=connector.id, label=label[:200]))
            return text, failed
        return f"no tool named {call.name}", True

    def routes(self) -> list[Route]:
        return [
            Route("/v1/orgs/{organization}/assistant", self.get, methods=["GET"]),
            Route("/v1/orgs/{organization}/assistant", self.update, methods=["PATCH"]),
        ]


def _typing_for() -> Any:
    from plural.fake_hub.chat import TYPING_FOR

    return TYPING_FOR
