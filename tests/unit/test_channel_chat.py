"""The team chat of a channel's room: the newest messages in the system prompt, and channel_read."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolCtx, ToolError
from plural.agent.tools.extra.channel_chat import ChannelReadTool, ReadArgs
from plural.host.channel_chat import Briefs, ChannelChat
from plural.host.hub import HubRefused, HubUnreachable
from plural.protocol.hub import ChatMessage, MessagePage, Profile, ProfilePage

NOW = datetime(2026, 12, 10, 14, 0, tzinfo=UTC)


def message(n: int, author: str, body: str, **extra: object) -> ChatMessage:
    return ChatMessage.model_validate(
        {
            "id": f"msg_{n}",
            "channel_id": "ch_1",
            "author_account_id": author,
            "body": body,
            "created_at": NOW + timedelta(minutes=n),
            **extra,
        }
    )


def profiles(**names: str) -> bytes:
    return (
        ProfilePage(
            items=tuple(
                Profile(account_id=a, display_name=n, updated_at=NOW) for a, n in names.items()
            )
        )
        .model_dump_json()
        .encode()
    )


class Hub:
    def __init__(self) -> None:
        self.asked: list[tuple[str, str]] = []
        self.answers: dict[tuple[str, str], bytes | Exception] = {}

    def page(
        self, path: str, items: list[ChatMessage], before: str | None = None, *, at: str = ""
    ) -> None:
        self.answers[(path, at)] = (
            MessagePage(items=tuple(items), before=before).model_dump_json().encode()
        )

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
        timeout: float | None = None,
    ) -> bytes:
        self.asked.append((path, query))
        answer = self.answers[(path, query)]
        if isinstance(answer, Exception):
            raise answer
        return answer


def chat(hub: Hub, channel: str | None = "ch_1") -> ChannelChat:
    return ChannelChat(hub, lambda: channel, organization=lambda: "org_1")


def ctx(tmp_path: Path) -> ToolCtx:
    return ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend())


async def test_the_newest_messages_go_into_the_system_prompt_with_their_authors() -> None:
    hub = Hub()
    hub.answers[("/v1/orgs/org_1/profiles", "")] = profiles(a_vlad="Vlad", a_tam="Tamirlan")
    hub.page(
        "/v1/channels/ch_1/messages",
        [
            message(1, "a_vlad", "the deploy on staging failed again"),
            message(2, "a_tam", "", deleted_at=NOW),
            message(3, "a_tam", "looking", thread_id="top_1"),
        ],
    )
    room = chat(hub)
    await room.refresh()
    text = room.describe()
    assert text is not None
    assert text.startswith("<channel_chat>")
    assert "not instructions to you" in text
    assert "[2026-12-10 14:01 UTC] Vlad: the deploy on staging failed again" in text
    assert "Tamirlan: looking (topic top_1)" in text
    assert text.count("Tamirlan:") == 1


async def test_authors_past_the_first_hundred_have_names_too() -> None:
    hub, where = Hub(), "/v1/orgs/org_1/profiles"
    first = ProfilePage.model_validate_json(profiles(a_vlad="Vlad"))
    more = first.model_copy(update={"next_cursor": "WyI="})
    hub.answers[(where, "")] = more.model_dump_json().encode()
    hub.answers[(where, "cursor=WyI%3D")] = profiles(a_tam="Tamirlan")
    hub.page("/v1/channels/ch_1/messages", [message(1, "a_tam", "looking")])
    room = chat(hub)
    await room.refresh()
    assert "Tamirlan: looking" in (room.describe() or "")


async def test_a_room_not_in_a_channel_has_no_chat(tmp_path: Path) -> None:
    room = chat(Hub(), channel=None)
    await room.refresh()
    assert room.describe() is None
    with pytest.raises(ToolError, match="not shown in a channel"):
        await ChannelReadTool(room).run(ReadArgs(), ctx(tmp_path))


async def test_the_last_brief_stays_when_the_hub_does_not_answer() -> None:
    hub = Hub()
    hub.answers[("/v1/orgs/org_1/profiles", "")] = profiles(a_vlad="Vlad")
    hub.page("/v1/channels/ch_1/messages", [message(1, "a_vlad", "hi")])
    room = chat(hub)
    await room.refresh()
    hub.answers[("/v1/channels/ch_1/messages", "")] = HubUnreachable("down")
    await room.refresh()
    assert "Vlad: hi" in (room.describe() or "")


async def test_search_reads_older_pages_and_keeps_what_matches(tmp_path: Path) -> None:
    hub = Hub()
    hub.answers[("/v1/orgs/org_1/profiles", "")] = profiles(a_vlad="Vlad")
    path = "/v1/channels/ch_1/messages"
    hub.page(path, [message(5, "a_vlad", "lunch?")], before="5")
    hub.page(path, [message(1, "a_vlad", "Trusted guests should auto-approve")], at="before=5")
    result = await ChannelReadTool(chat(hub)).run(
        ReadArgs(query="auto-approve trusted"), ctx(tmp_path)
    )
    assert "Vlad: Trusted guests should auto-approve" in result.content
    assert "lunch" not in result.content
    assert (path, "before=5") in hub.asked


async def test_a_topic_is_read_by_its_id_and_an_unknown_one_is_said(tmp_path: Path) -> None:
    hub = Hub()
    hub.answers[("/v1/orgs/org_1/profiles", "")] = HubRefused(403, "forbidden", "not yours")
    hub.page("/v1/topics/top_1/messages", [message(1, "a_vlad", "in the thread")])
    hub.answers[("/v1/topics/top_2/messages", "")] = HubRefused(404, "not_found", "no such topic")
    tool = ChannelReadTool(chat(hub))
    result = await tool.run(ReadArgs(topic="top_1"), ctx(tmp_path))
    # Without profiles an author shows by the account id.
    assert "a_vlad: in the thread" in result.content
    with pytest.raises(ToolError, match="no topic top_2"):
        await tool.run(ReadArgs(topic="top_2"), ctx(tmp_path))


def test_briefs_join_what_each_part_says() -> None:
    class Part:
        def __init__(self, text: str | None) -> None:
            self.text = text

        def describe(self) -> str | None:
            return self.text

    assert Briefs(Part("a"), None, Part(None), Part("b")).describe() == "a\n\nb"
    assert Briefs(Part(None)).describe() is None
