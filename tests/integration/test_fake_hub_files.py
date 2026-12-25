"""The files of a channel (ADR 0062), on the public fake, by two people of one organization."""

import base64
from typing import Any

from tests.integration.test_fake_hub_chat import events, org_with_two, say
from tests.integration.test_fake_hub_orgs import Hub, code
from tests.integration.test_fake_hub_tasks import add as add_task


def upload(hub: Hub, who: str, channel: str, name: str = "plan.md", text: str = "one") -> str:
    data = base64.b64encode(text.encode()).decode()
    body = {"kind": "file", "name": name, "mime": "text/markdown", "data": data}
    made = hub.send(who, "POST", f"/v1/channels/{channel}/attachments", body)
    assert made.status_code == 201
    return made.json()["id"]


def add(hub: Hub, who: str, channel: str, name: str = "plan.md", **extra: object) -> Any:
    body = {"attachment": upload(hub, who, channel, name), **extra}
    return hub.send(who, "POST", f"/v1/channels/{channel}/files", body)


def version(hub: Hub, who: str, file: Any, base: int, text: str = "two", **extra: object) -> Any:
    made = upload(hub, who, file["channel_id"], file["file"]["name"], text)
    body = {"attachment": made, "base_version": base, **extra}
    return hub.send(who, "POST", f"/v1/files/{file['id']}/versions", body)


def note(hub: Hub, who: str, file: Any, body: str, **extra: object) -> Any:
    path = f"/v1/files/{file['id']}/notes"
    return hub.send(who, "POST", path, {"version": 1, "body": body, **extra})


def files(hub: Hub, who: str, channel: str, query: str = "") -> list[Any]:
    return hub.send(who, "GET", f"/v1/channels/{channel}/files?{query}").json()["items"]


def text_of(hub: Hub, who: str, attachment: str, query: str = "") -> str:
    reply = hub.send(who, "GET", f"/v1/attachments/{attachment}{query}")
    assert reply.status_code == 200
    return base64.b64decode(reply.json()["data"]).decode()


def test_files_come_from_messages_tasks_and_pages_by_themselves() -> None:
    hub, _, channel = org_with_two()
    sent, on_task, on_page, unsent = (
        upload(hub, "a_own", channel, name)
        for name in ("chat.md", "task.md", "page.md", "unsent.md")
    )
    say(hub, "a_own", channel, "look", attachments=[sent])
    add_task(hub, "a_own", channel, files=[{"id": on_task, "made_by": "agent"}])
    body = {"title": "How", "body": f"[page](plural-attachment:{on_page})"}
    assert hub.send("a_own", "POST", f"/v1/channels/{channel}/context", body).status_code == 201
    add(hub, "a_bob", channel, "added.md")

    shown = {f["file"]["name"]: f for f in files(hub, "a_bob", channel)}
    assert {name: f["source"]["kind"] for name, f in shown.items()} == {
        "chat.md": "chat",
        "task.md": "task",
        "page.md": "page",
        "added.md": "added",
    }
    assert shown["task.md"]["source"]["title"] == "Refunds"
    assert [f["file"]["name"] for f in files(hub, "a_bob", channel, "made_by=agent")] == ["task.md"]
    assert [f["id"] for f in files(hub, "a_bob", channel, "q=PAGE")] == [on_page]
    assert hub.send("a_bob", "GET", f"/v1/files/{unsent}").status_code == 404


def test_the_list_goes_on_and_strangers_see_none_of_it() -> None:
    hub, _, channel = org_with_two()
    made = [add(hub, "a_own", channel, f"{n}.md").json()["file"]["id"] for n in range(3)]
    path = f"/v1/channels/{channel}/files"
    first = hub.send("a_own", "GET", f"{path}?limit=2").json()
    rest = hub.send("a_own", "GET", f"{path}?limit=2&cursor={first['next_cursor']}").json()
    assert {f["id"] for f in first["items"] + rest["items"]} == set(made)
    assert rest["next_cursor"] is None
    hub.org("a_eve", "Other")
    assert hub.send("a_eve", "GET", path).status_code == 404
    assert hub.send("a_eve", "GET", f"/v1/files/{made[0]}").status_code == 404


def test_a_new_version_keeps_the_link_and_answers_notes() -> None:
    hub, org, channel = org_with_two()
    sent = upload(hub, "a_own", channel)
    say(hub, "a_own", channel, "look", attachments=[sent])
    (file,) = files(hub, "a_bob", channel)
    detail = note(hub, "a_bob", file, "Say who pays", quote="one").json()
    asked = detail["notes"][0]["id"]
    assert detail["file"]["open_notes"] == 1
    cursor = events(hub, "a_bob", org)["cursor"]

    made = version(hub, "a_own", file, 1, resolves=[asked], made_by="agent").json()
    assert (made["file"]["id"], made["file"]["version"]) == (sent, 2)
    assert (made["file"]["made_by"], made["file"]["open_notes"]) == ("agent", 0)
    assert [v["number"] for v in made["versions"]] == [2, 1]
    assert made["notes"][0]["resolved_in"] == 2
    told = [e["file"]["version"] for e in events(hub, "a_bob", org, cursor)["items"]]
    assert told == [2]
    # The message keeps what was sent; a link asks for the latest. A version's id finds its file.
    assert text_of(hub, "a_bob", sent) == "one"
    assert text_of(hub, "a_bob", sent, "?latest=1") == "two"
    later = made["file"]["file"]["id"]
    assert hub.send("a_bob", "GET", f"/v1/files/{later}").json()["file"]["id"] == sent
    assert len(files(hub, "a_bob", channel)) == 1


def test_a_version_is_not_put_over_one_nobody_read() -> None:
    hub, _, channel = org_with_two()
    file = add(hub, "a_own", channel).json()["file"]
    assert version(hub, "a_bob", file, 1).status_code == 201
    late = version(hub, "a_own", file, 1)
    assert (late.status_code, code(late)) == (409, "file_changed")
    assert version(hub, "a_own", file, 2).json()["file"]["version"] == 3


def test_an_answer_that_was_lost_is_given_again() -> None:
    hub, _, channel = org_with_two()
    body: dict[str, object] = {"attachment": upload(hub, "a_own", channel)}
    path = f"/v1/channels/{channel}/files"
    file = hub.send("a_own", "POST", path, body).json()["file"]
    assert hub.send("a_own", "POST", path, body).json()["file"] == file
    body = {"attachment": upload(hub, "a_own", channel), "base_version": 1}
    path = f"/v1/files/{file['id']}/versions"
    first = hub.send("a_own", "POST", path, body).json()
    assert hub.send("a_own", "POST", path, body).json() == first


def test_only_a_fresh_upload_of_ones_own_is_added() -> None:
    hub, org, channel = org_with_two()
    path = f"/v1/channels/{channel}/files"
    theirs = upload(hub, "a_bob", channel)
    assert code(hub.send("a_own", "POST", path, {"attachment": theirs})) == "bad_attachment"
    other = upload(hub, "a_own", hub.channel("a_own", org, "other").json()["id"])
    assert code(hub.send("a_own", "POST", path, {"attachment": other})) == "bad_attachment"
    sent = upload(hub, "a_own", channel)
    say(hub, "a_own", channel, "look", attachments=[sent])
    assert code(hub.send("a_own", "POST", path, {"attachment": sent})) == "attachment_sent"


def test_a_deleted_message_takes_its_file_unless_it_has_versions() -> None:
    hub, _, channel = org_with_two()
    one, two = upload(hub, "a_own", channel, "one.md"), upload(hub, "a_own", channel, "two.md")
    messages = [
        say(hub, "a_own", channel, "look", attachments=[name]).json()["id"] for name in (one, two)
    ]
    file = next(f for f in files(hub, "a_own", channel) if f["id"] == two)
    note(hub, "a_bob", {"id": one}, "gone with it")
    version(hub, "a_bob", file, 1)
    for message in messages:
        hub.send("a_own", "DELETE", f"/v1/messages/{message}")
    (left,) = files(hub, "a_own", channel)
    assert (left["id"], left["version"], left["source"]["kind"]) == (two, 2, "added")


def test_who_deletes_a_file_and_when() -> None:
    hub, org, channel = org_with_two()
    file = add(hub, "a_own", channel).json()["file"]
    latest = version(hub, "a_bob", file, 1).json()["file"]["file"]["id"]
    path = f"/v1/files/{file['id']}"
    assert code(hub.send("a_bob", "DELETE", path)) == "forbidden"
    page = {"title": "How", "body": f"[plan](plural-attachment:{file['id']})"}
    entry = hub.send("a_own", "POST", f"/v1/channels/{channel}/context", page).json()
    assert code(hub.send("a_own", "DELETE", path)) == "file_in_use"
    away = f"/v1/context/{entry['id']}"
    hub.send("a_own", "PATCH", away, {"status": "archived"})
    assert hub.send("a_own", "DELETE", away).status_code == 204
    cursor = events(hub, "a_bob", org)["cursor"]
    assert hub.send("a_own", "DELETE", path).status_code == 204
    assert files(hub, "a_own", channel) == []
    assert hub.send("a_own", "GET", f"/v1/attachments/{latest}").status_code == 404
    (told,) = events(hub, "a_bob", org, cursor)["items"]
    assert (told["what"], told["id"]) == ("file", file["id"])


def test_notes_are_closed_by_anyone_and_deleted_by_their_author() -> None:
    hub, _, channel = org_with_two()
    file = add(hub, "a_own", channel).json()["file"]
    assert code(note(hub, "a_bob", file, "what?", version=2)) == "bad_version"
    made = note(hub, "a_own", file, "here", point={"x": 0.5, "y": 0.2}).json()["notes"][0]
    path = f"/v1/files/{file['id']}/notes/{made['id']}"
    closed = hub.send("a_bob", "PATCH", path, {"resolved": True}).json()
    assert (closed["notes"][0]["resolved_by"], closed["file"]["open_notes"]) == ("a_bob", 0)
    assert hub.send("a_bob", "PATCH", path, {"resolved": False}).json()["file"]["open_notes"] == 1
    assert code(hub.send("a_bob", "DELETE", path)) == "forbidden"
    assert hub.send("a_own", "DELETE", path).json()["notes"] == []


def test_a_session_is_named_only_while_it_is_open() -> None:
    hub, _, channel = org_with_two()
    room = f"/v1/channels/{channel}/rooms/r_mine"
    hub.publish("a_own", channel, "r_mine")
    made = add(hub, "a_bob", channel, room_id="r_mine").json()["file"]
    assert made["source"]["kind"] == "added"
    hub.send("a_bob", "DELETE", f"/v1/files/{made['id']}")
    add(hub, "a_own", channel, room_id="r_mine", made_by="agent")
    (file,) = files(hub, "a_bob", channel)
    assert (file["source"]["kind"], file["source"]["id"]) == ("session", "r_mine")
    hub.send("a_own", "PATCH", room, {"visibility": "private"})
    assert files(hub, "a_bob", channel)[0]["source"]["kind"] == "added"


def test_an_archived_channel_is_only_read() -> None:
    hub, org, channel = org_with_two()
    file = add(hub, "a_own", channel).json()["file"]
    made = upload(hub, "a_own", channel)
    hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channel}")
    assert len(files(hub, "a_own", channel)) == 1
    body = {"attachment": made, "base_version": 1}
    late = hub.send("a_own", "POST", f"/v1/files/{file['id']}/versions", body)
    assert code(late) == "channel_archived"
