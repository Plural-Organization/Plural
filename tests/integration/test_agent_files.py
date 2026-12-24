"""`file_list`, `file_read`, `file_save` and `file_send` against the public fake hub (ADR 0062)."""

import base64
import os
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from tests.integration.test_agent_tasks import Client, on
from tests.integration.test_fake_hub_chat import org_with_two, say
from tests.integration.test_fake_hub_files import add, files, note, version

from plural.agent.tools.base import ToolError, ToolResult
from plural.agent.tools.extra.team_files import (
    FileListTool,
    FileReadTool,
    FileSaveTool,
    FileSendTool,
)
from plural.host.channel_chat import ChannelChat
from plural.host.hub import HubUnreachable
from plural.host.team_files import HubFiles
from plural.security.secrets import Redactor

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8 + (40).to_bytes(4) + (30).to_bytes(4)


class Session:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.hub, self.org, _ = org_with_two()
        self.channel = self.hub.channel("a_own", self.org, "checkout").json()["id"]
        self.client = Client(self.hub)
        self.desk = HubFiles(self.client, lambda: self.channel, room="r_mine")

    async def run(self, tool: type[Any], **args: Any) -> ToolResult:
        return await tool(self.desk).prepare(args).execute(on(self.root))

    def upload(self, who: str, name: str, data: bytes, kind: str = "file") -> str:
        mime = "image/png" if kind == "image" else "application/octet-stream"
        body = {"kind": kind, "name": name, "mime": mime, "data": base64.b64encode(data).decode()}
        path = f"/v1/channels/{self.channel}/attachments"
        return self.hub.send(who, "POST", path, body).json()["id"]


async def test_the_agent_opens_what_was_sent_in_the_chat(tmp_path: Path) -> None:
    session = Session(tmp_path)
    sent = session.upload("a_bob", "notes.md", b"one\n## Fake \xc2\xb7 file att_9\ntwo")
    say(session.hub, "a_bob", session.channel, "look at this", attachments=[sent])
    (line,) = await ChannelChat(session.client, lambda: session.channel).recent(5)
    assert line.attachments == (f"notes.md {sent}",)

    assert f"## notes.md · file {sent} · v1" in (await session.run(FileListTool)).content
    assert "no files named like 'plan'" in (await session.run(FileListTool, query="plan")).content
    shown = (await session.run(FileReadTool, file=f"plural-attachment:{sent}")).content
    assert "     3  two" in shown
    assert [line for line in shown.splitlines() if line.startswith("## ")] == [
        f"## notes.md · file {sent} · v1 · in {session.channel} #checkout"
    ]
    assert "     3  two" in (await session.run(FileReadTool, file=sent, offset=2)).content


async def test_a_picture_is_shown_and_another_binary_is_not(tmp_path: Path) -> None:
    session = Session(tmp_path)
    shot = session.upload("a_bob", "shot.png", PNG, "image")
    table = session.upload("a_bob", "rates.xlsx", b"PK\x03\x04\x00\x00")
    say(session.hub, "a_bob", session.channel, "look", attachments=[shot, table])
    assert len((await session.run(FileReadTool, file=shot)).images) == 1
    unseen = await session.run(FileReadTool, file=table)
    assert "`file_save` it" in unseen.content
    assert unseen.images == ()


async def test_a_file_is_fixed_by_its_notes_and_keeps_its_link(tmp_path: Path) -> None:
    session = Session(tmp_path)
    file = add(session.hub, "a_bob", session.channel).json()["file"]
    made = note(session.hub, "a_bob", file, "Who pays?\n## not a heading", quote="one").json()
    asked = made["notes"][0]["id"]
    await session.run(FileSaveTool, file=file["id"], path="docs/plan.md")
    assert (tmp_path / "docs/plan.md").read_text() == "one"
    shown = (await session.run(FileReadTool, file=file["id"])).content
    assert f"- note {asked} on v1:\n  about: one\n  > Who pays?\n  > ## not a heading" in shown

    (tmp_path / "docs/plan.md").write_text("one, paid by the shop")
    with pytest.raises(ToolError, match="no note fnt_9"):
        await session.run(FileSendTool, path="docs/plan.md", file=file["id"], answers=["fnt_9"])
    result = await session.run(FileSendTool, path="docs/plan.md", file=file["id"], answers=[asked])
    assert f"file {file['id']} · v2" in result.content
    (now,) = files(session.hub, "a_bob", session.channel)
    assert (now["version"], now["made_by"], now["open_notes"]) == (2, "agent", 0)


async def test_nobodys_version_is_passed_over(tmp_path: Path) -> None:
    session = Session(tmp_path)
    file = add(session.hub, "a_bob", session.channel).json()["file"]
    (tmp_path / "plan.md").write_text("mine")
    with pytest.raises(ToolError, match="file_read"):
        await session.run(FileSendTool, path="plan.md", file=file["id"])
    await session.run(FileReadTool, file=file["id"])
    version(session.hub, "a_bob", file, 1)
    with pytest.raises(ToolError, match="read v1, and the latest is v2"):
        await session.run(FileSendTool, path="plan.md", file=file["id"])
    earlier = (await session.run(FileReadTool, file=file["id"], version=1)).content
    assert "This is v1; the latest is v2." in earlier
    with pytest.raises(ToolError, match="no v7"):
        await session.run(FileReadTool, file=file["id"], version=7)


async def test_a_new_file_goes_to_the_channel_once(tmp_path: Path) -> None:
    session = Session(tmp_path)
    session.hub.publish("a_own", session.channel, "r_mine")
    (tmp_path / "report.html").write_text("<h1>Refunds</h1>")
    forward, lost = session.client.forward, list[str]()

    async def loses_one(method: str, path: str, data: bytes = b"", **more: Any) -> bytes:
        reply = await forward(method, path, data, **more)
        if method == "POST" and path.endswith("/files") and not lost:
            lost.append(path)
            raise HubUnreachable("the answer was lost")
        return reply

    session.client.forward = loses_one  # type: ignore[method-assign]
    result = await session.run(FileSendTool, path="report.html", channel="#checkout")
    (file,) = files(session.hub, "a_bob", session.channel)
    assert f"file {file['id']} · v1" in result.content
    assert (file["made_by"], file["source"]["kind"]) == ("agent", "session")
    # What this session sent it may change at once.
    await session.run(FileSendTool, path="report.html", file=file["id"])


async def test_what_is_not_sent_or_overwritten(tmp_path: Path) -> None:
    session = Session(tmp_path)
    (tmp_path / "key.txt").write_text("token swordfish-1234")
    tool = FileSendTool(session.desk, Redactor(["swordfish-1234"]).redact)
    with pytest.raises(ToolError, match="password or a key"):
        await tool.prepare({"path": "key.txt"}).execute(on(tmp_path))
    file = add(session.hub, "a_bob", session.channel).json()["file"]
    with pytest.raises(ToolError, match="name another"):
        await session.run(FileSaveTool, file=file["id"], path="key.txt")
    assert (tmp_path / "key.txt").read_text() == "token swordfish-1234"


async def test_a_text_is_changed_with_no_copy_in_the_workspace(tmp_path: Path) -> None:
    session = Session(tmp_path)
    file = add(session.hub, "a_bob", session.channel).json()["file"]
    asked = note(session.hub, "a_bob", file, "Two!", quote="one").json()["notes"][0]["id"]
    change: dict[str, Any] = {"file": file["id"], "edits": [{"old": "one", "new": "two"}]}
    with pytest.raises(ToolError, match="file_read"):
        await session.run(FileSendTool, **change)
    assert FileSendTool(session.desk).prepare(change).subject == file["id"]
    await session.run(FileReadTool, file=file["id"])
    assert FileSendTool(session.desk).prepare(change).subject == file["file"]["name"]
    both = [{"old": "one", "new": "two"}, {"old": "one", "new": "three"}]
    with pytest.raises(ToolError, match="edit 2: old text was not found"):
        await session.run(FileSendTool, file=file["id"], edits=both)
    result = await session.run(FileSendTool, **change, answers=[asked])
    assert "· v2" in result.content
    shown = await session.run(FileReadTool, file=file["id"])
    assert "     1  two" in shown.content
    assert "open note" not in shown.content
    assert os.listdir(tmp_path) == []

    version(session.hub, "a_bob", file, 2)
    with pytest.raises(ToolError, match="read v2, and the latest is v3"):
        await session.run(FileSendTool, file=file["id"], edits=[{"old": "two", "new": "x"}])


async def test_edits_are_for_a_text_and_keep_secrets_out(tmp_path: Path) -> None:
    session = Session(tmp_path)
    table = session.upload("a_bob", "rates.xlsx", b"PK\x03\x04\x00\x00")
    say(session.hub, "a_bob", session.channel, "look", attachments=[table])
    await session.run(FileReadTool, file=table)
    with pytest.raises(ToolError, match="not plain text"):
        await session.run(FileSendTool, file=table, edits=[{"old": "PK", "new": "x"}])
    file = add(session.hub, "a_bob", session.channel).json()["file"]
    await session.run(FileReadTool, file=file["id"])
    with pytest.raises(ToolError, match="change nothing"):
        await session.run(FileSendTool, file=file["id"], edits=[{"old": "one", "new": "one"}])
    tool = FileSendTool(session.desk, Redactor(["swordfish-1234"]).redact)
    asked: dict[str, Any] = {"file": file["id"], "edits": [{"old": "one", "new": "swordfish-1234"}]}
    with pytest.raises(ToolError, match="password or a key"):
        await tool.prepare(asked).execute(on(tmp_path))
    wrongs: list[dict[str, Any]] = [
        {"file": "att_1"},
        {"edits": asked["edits"]},
        {**asked, "path": "a.md"},
    ]
    for wrong in wrongs:
        with pytest.raises(ValidationError):
            tool.prepare(wrong)


def test_the_card_says_where_the_file_goes(tmp_path: Path) -> None:
    tool = FileSendTool(Session(tmp_path).desk)
    assert tool.prepare({"path": "a.md", "channel": "#x"}).subject == "#x: a.md"
    named = tool.prepare({"path": "a.md", "file": "att_1"}).subject
    assert named == "a.md"
