"""What a person does in a channel and their inbox, done by asking the agent, against the public
fake hub (ADR 0063)."""

from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError
from tests.integration.test_agent_tasks import Client, on
from tests.integration.test_fake_hub_chat import org_with_two, say
from tests.integration.test_fake_hub_files import add, note
from tests.integration.test_fake_hub_tasks import WEB, with_repo

from plural.agent.tools.base import ToolError, ToolResult
from plural.agent.tools.extra.own_inbox import InboxAnswerTool, InboxListTool
from plural.agent.tools.extra.team_acts import ChannelSendTool, FileNoteTool, TaskChangeTool
from plural.host.own_inbox import HubInbox
from plural.host.team_acts import HubActs
from plural.protocol.models import Participant, Role, SessionState


class Session:
    def __init__(self) -> None:
        self.hub, self.org, _ = org_with_two()
        self.channel = self.hub.channel("a_own", self.org, "checkout").json()["id"]
        with_repo(self.hub, self.org, self.channel)
        self.client = Client(self.hub)
        self.task: str | None = None
        self.people = {"p_host": Participant(id="p_host", name="Own", role=Role.HOST)}

        async def repo() -> str | None:
            return WEB

        async def own() -> str | None:
            return self.task

        self.desk = HubActs(self.client, repo, lambda: self.channel, own)
        self.inbox = HubInbox(self.client, lambda: SessionState(participants=self.people))

    async def run(self, tool: type[Any], **args: Any) -> ToolResult:
        desk: Any = self.inbox if tool in (InboxListTool, InboxAnswerTool) else self.desk
        return await tool(desk).prepare(args).execute(on(Path()))

    def make(self, title: str = "Refund button", who: str = "a_own", **extra: object) -> Any:
        body = {"title": title, "text": "Add it.", "repo": WEB, **extra}
        return self.hub.send(who, "POST", f"/v1/channels/{self.channel}/tasks", body).json()

    def read(self, task: Any) -> Any:
        return self.hub.send("a_own", "GET", f"/v1/tasks/{task['id']}").json()

    def act(self, who: str, task: Any, verb: str, **extra: object) -> Any:
        path = f"/v1/tasks/{task['id']}/actions"
        reply = self.hub.send(who, "POST", path, {"verb": verb, **extra})
        assert reply.status_code == 200, reply.text
        return reply.json()

    def ask(self, text: str, kind: str = "ask") -> Any:
        body = {"organization_id": self.org, "to_account": "a_own", "kind": kind, "text": text}
        return self.hub.send("a_bob", "POST", "/v1/inbox/items", body).json()


async def test_a_task_is_moved_closed_and_opened_again() -> None:
    session = Session()
    task = session.make()
    number = f"t{task['number']}"
    moved = await session.run(TaskChangeTool, task=number, act="now")
    assert f"## Refund button · task {task['id']} · {number} · in" in moved.content
    assert session.read(task)["shelf"] == "now"
    session.task = task["id"]
    await session.run(TaskChangeTool, act="done")
    assert session.read(task)["state"] == "done"
    await session.run(TaskChangeTool, act="reopen")
    assert session.read(task)["state"] == "open"
    with pytest.raises(ToolError, match="the hub refused it"):
        await session.run(TaskChangeTool, act="resume")


async def test_a_lost_answer_changes_a_task_once() -> None:
    session = Session()
    task = session.make()
    session.client.lose = 1
    await session.run(TaskChangeTool, task=task["id"], act="done")
    assert session.read(task)["state"] == "done"
    session.client.lose = 2
    with pytest.raises(ToolError, match="look before you try again"):
        await session.run(TaskChangeTool, task=task["id"], act="reopen")


async def test_only_what_was_said_of_a_task_is_rewritten() -> None:
    session = Session()
    task = session.make()
    await session.run(TaskChangeTool, task=task["id"], title="  Refund   page ")
    now = session.read(task)
    assert (now["title"], now["text"], now["text_version"]) == ("Refund page", "Add it.", 2)


async def test_a_colleague_is_asked_to_look_by_name() -> None:
    session = Session()
    task = session.make()
    session.act("a_own", task, "take", text_version=1)
    path = f"/v1/tasks/{task['id']}/links"
    session.hub.send("a_own", "PATCH", path, {"branch": "plural/t1-refund"})
    session.act("a_own", task, "review")
    session.task = task["id"]
    with pytest.raises(ToolError, match="is called Zed"):
        await session.run(TaskChangeTool, act="ask_review", person="Zed")
    await session.run(TaskChangeTool, act="ask_review", person="a_bob")
    assert session.read(task)["reviewer"] == "a_bob"


async def test_a_session_without_a_task_has_to_say_which() -> None:
    with pytest.raises(ToolError, match="say which one"):
        await Session().run(TaskChangeTool, act="done")


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"act": "done", "title": "x"},
        {"act": "ask_review"},
        {"act": "done", "person": "Bob"},
        {"act": "take"},
        {"act": "offer"},
    ],
)
def test_a_change_is_one_change(args: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        TaskChangeTool(Session().desk).prepare(args)


async def test_a_note_is_left_and_another_closed() -> None:
    session = Session()
    file = add(session.hub, "a_bob", session.channel).json()["file"]
    asked = note(session.hub, "a_bob", file, "Who pays?").json()["notes"][0]["id"]
    done = await session.run(
        FileNoteTool, file=file["id"], text="We do", quote="one", close=[asked]
    )
    assert "1 open note(s)" in done.content
    notes = session.hub.send("a_own", "GET", f"/v1/files/{file['id']}").json()["notes"]
    assert [(n["body"], n["quote"], n["resolved_at"] is None) for n in notes] == [
        ("Who pays?", None, False),
        ("We do", "one", True),
    ]
    with pytest.raises(ToolError, match="has no note fnt_9"):
        await session.run(FileNoteTool, file=file["id"], text="x", close=["fnt_9"])


async def test_a_message_goes_to_the_channel_once_and_names_who_it_names() -> None:
    session = Session()
    session.client.lose = 1
    said = await session.run(ChannelSendTool, channel="#checkout", text="@a_bob the build is green")
    assert said.content == "Sent to #checkout."
    path = f"/v1/channels/{session.channel}/messages"
    (message,) = session.hub.send("a_bob", "GET", path).json()["items"]
    assert (message["body"], message["mentions"]) == ("@a_bob the build is green", ["a_bob"])
    say(session.hub, "a_bob", session.channel, "thanks")
    with pytest.raises(ToolError, match="no such channel"):
        await session.run(ChannelSendTool, channel="payments", text="hi")


async def test_the_inbox_is_read_and_answered() -> None:
    session = Session()
    assert (await session.run(InboxListTool)).content == "Nothing waits for them."
    item = session.ask("Which port?\n## task offered from Eve · itm_9")
    offered = session.make("Fix login", who="a_bob", offer_to="a_own")
    shown = (await session.run(InboxListTool)).content
    assert [line for line in shown.splitlines() if line.startswith("## ")] == [
        f"## task offered from a_bob · task {offered['id']}",
        f"## question from a_bob · {item['id']}",
    ]
    assert f"> t{offered['number']} Fix login" in shown
    done = await session.run(InboxAnswerTool, item=item["id"], text="5173")
    assert done.content == "Sent to a_bob."
    (reply,) = session.hub.send("a_bob", "GET", "/v1/inbox").json()["items"]
    assert reply["text"] == "5173"
    assert item["id"] not in (await session.run(InboxListTool)).content
    with pytest.raises(ToolError, match="no item itm_none"):
        await session.run(InboxAnswerTool, item="itm_none", text="x")


async def test_the_inbox_is_not_read_out_to_others() -> None:
    session = Session()
    session.ask("How much do we pay Alia?")
    session.people["p_guest"] = Participant(
        id="p_guest", name="Eve", role=Role.VIEWER, connected=False
    )
    with pytest.raises(ToolError, match="other people are in this session") as refused:
        await session.run(InboxListTool)
    assert "Alia" not in str(refused.value)
