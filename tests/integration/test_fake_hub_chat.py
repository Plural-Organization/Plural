"""Profiles, presence, channel chat, topics and the event stream (ADR 0026), on the public fake."""

from datetime import timedelta
from typing import Any

from tests.integration.test_fake_hub_orgs import Hub, code


def org_with_two() -> tuple[Hub, str, str]:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_bob")
    channel = hub.channel("a_own", org).json()["id"]
    return hub, org, channel


def say(hub: Hub, who: str, channel: str, body: str, **extra: object) -> Any:
    return hub.send(who, "POST", f"/v1/channels/{channel}/messages", {"body": body, **extra})


def events(hub: Hub, who: str, org: str, after: str | None = None) -> Any:
    query = "?wait=0" if after is None else f"?after={after}&wait=0"
    return hub.send(who, "GET", f"/v1/orgs/{org}/events{query}").json()


def test_a_profile_starts_from_the_name_and_changes_only_what_is_sent() -> None:
    hub = Hub()
    hub.org("a_own")
    profile = hub.send("a_own", "GET", "/v1/me/profile").json()
    assert profile["display_name"] == "a_own"
    assert profile["banner_color"] == "#743ed8"

    changed = hub.send(
        "a_own", "PATCH", "/v1/me/profile", {"about": "backend", "pronouns": "they/them"}
    )
    assert changed.status_code == 200
    assert changed.json()["about"] == "backend"
    assert changed.json()["display_name"] == "a_own"

    cleared = hub.send("a_own", "PATCH", "/v1/me/profile", {"about": None}).json()
    assert cleared["about"] is None
    assert cleared["pronouns"] == "they/them"

    assert hub.send("a_own", "PATCH", "/v1/me/profile", {}).status_code == 422
    assert hub.send("a_own", "PATCH", "/v1/me/profile", {"banner_color": "red"}).status_code == 422
    picture = {"avatar": "data:text/html;base64,PGI+"}
    assert hub.send("a_own", "PATCH", "/v1/me/profile", picture).status_code == 422


def test_invisible_reads_as_offline_to_colleagues_and_a_quiet_app_goes_offline() -> None:
    hub, org, _ = org_with_two()
    events(hub, "a_bob", org)
    events(hub, "a_own", org)

    def seen_by_owner() -> dict[str, str]:
        items = hub.send("a_own", "GET", f"/v1/orgs/{org}/profiles").json()["items"]
        return {p["account_id"]: p["presence"] for p in items}

    assert seen_by_owner()["a_bob"] == "online"
    hub.send("a_bob", "PUT", "/v1/me/presence", {"presence": "dnd"})
    assert seen_by_owner()["a_bob"] == "dnd"

    mine = hub.send("a_bob", "PUT", "/v1/me/presence", {"presence": "invisible"}).json()
    assert mine["presence"] == "invisible"
    assert seen_by_owner()["a_bob"] == "offline"

    hub.send("a_bob", "PUT", "/v1/me/presence", {"presence": "online"})
    hub.now += timedelta(minutes=5)
    events(hub, "a_own", org)
    assert seen_by_owner()["a_bob"] == "offline"


def test_a_nickname_is_per_organization() -> None:
    hub, org, _ = org_with_two()
    other = hub.org("a_bob", "side")
    mine = f"/v1/orgs/{org}/me/profile"
    changed = hub.send("a_bob", "PATCH", mine, {"name": "Bek", "about": "here for the API"}).json()
    assert (changed["name"], changed["about"]) == ("Bek", "here for the API")
    assert hub.send("a_bob", "PATCH", mine, {"name": None}).status_code == 422
    assert hub.send("a_bob", "PATCH", mine, {}).status_code == 422
    assert hub.members("a_own", org)["a_bob"]["name"] == "Bek"
    assert hub.members("a_bob", other)["a_bob"]["name"] == "a_bob"


def test_channel_chat_pages_oldest_first_and_only_members_read_it() -> None:
    hub, _org, channel = org_with_two()
    for n in range(60):
        assert say(hub, "a_own" if n % 2 else "a_bob", channel, f"m{n}").status_code == 201

    page = hub.send("a_bob", "GET", f"/v1/channels/{channel}/messages").json()
    assert [m["body"] for m in page["items"]][:2] == ["m10", "m11"]
    assert page["items"][-1]["body"] == "m59"
    older = hub.send(
        "a_bob", "GET", f"/v1/channels/{channel}/messages?before={page['before']}"
    ).json()
    assert [m["body"] for m in older["items"]] == [f"m{n}" for n in range(10)]
    assert older["before"] is None

    assert hub.send("a_eve", "GET", f"/v1/channels/{channel}/messages").status_code == 404
    assert say(hub, "a_eve", channel, "hi").status_code == 404


def test_replies_mentions_edits_deletes_and_reactions() -> None:
    hub, _, channel = org_with_two()
    first = say(hub, "a_own", channel, "who broke main?").json()
    reply = say(
        hub, "a_bob", channel, "me", reply_to=first["id"], mentions=["a_own", "a_eve", "a_own"]
    ).json()
    assert reply["reply_to"] == first["id"]
    assert reply["mentions"] == ["a_own"]
    assert code(say(hub, "a_bob", channel, "x", reply_to="msg_nothere")) == "bad_reply"

    path = f"/v1/messages/{reply['id']}"
    assert hub.send("a_own", "PATCH", path, {"body": "not me"}).status_code == 403
    edited = hub.send("a_bob", "PATCH", path, {"body": "me, sorry"}).json()
    assert edited["body"] == "me, sorry"
    assert edited["edited_at"] is not None

    react = f"/v1/messages/{first['id']}/reactions"
    hub.send("a_own", "POST", react, {"emoji": "👀", "on": True})
    both = hub.send("a_bob", "POST", react, {"emoji": "👀", "on": True}).json()
    assert both["reactions"] == [{"emoji": "👀", "accounts": ["a_own", "a_bob"]}]
    gone = hub.send("a_own", "POST", react, {"emoji": "👀", "on": False}).json()
    assert gone["reactions"] == [{"emoji": "👀", "accounts": ["a_bob"]}]

    # The owner may delete anyone's message; it keeps its place with the text gone.
    assert hub.send("a_own", "DELETE", path).status_code == 204
    kept = hub.send("a_own", "GET", f"/v1/channels/{channel}/messages").json()["items"][-1]
    assert kept["id"] == reply["id"]
    assert kept["body"] == ""
    assert kept["deleted_at"] is not None
    assert hub.send("a_bob", "DELETE", f"/v1/messages/{first['id']}").status_code == 403


def test_a_topic_from_a_message_has_its_own_chat_and_counts_it() -> None:
    hub, _, channel = org_with_two()
    starter = say(hub, "a_own", channel, "token refresh is flaky").json()
    made = hub.send(
        "a_bob",
        "POST",
        f"/v1/channels/{channel}/topics",
        {"title": "Token refresh", "from_message": starter["id"], "body": "looking"},
    )
    assert made.status_code == 201
    topic = made.json()
    linked = hub.send("a_own", "GET", f"/v1/channels/{channel}/messages").json()["items"][0]
    assert linked["thread_id"] == topic["id"]
    again = {"title": "dup", "from_message": starter["id"]}
    assert (
        code(hub.send("a_own", "POST", f"/v1/channels/{channel}/topics", again)) == "topic_exists"
    )

    hub.send("a_own", "POST", f"/v1/topics/{topic['id']}/messages", {"body": "thanks"})
    inside = hub.send("a_own", "GET", f"/v1/topics/{topic['id']}/messages").json()["items"]
    assert [m["body"] for m in inside] == ["looking", "thanks"]
    assert all(m["topic_id"] == topic["id"] for m in inside)
    channel_chat = hub.send("a_own", "GET", f"/v1/channels/{channel}/messages").json()["items"]
    assert len(channel_chat) == 1

    listed = hub.send("a_own", "GET", f"/v1/channels/{channel}/topics").json()["items"]
    assert listed[0]["message_count"] == 2

    archived = hub.send("a_bob", "PATCH", f"/v1/topics/{topic['id']}", {"archived": True})
    assert archived.json()["archived_at"] is not None
    closed = hub.send("a_own", "POST", f"/v1/topics/{topic['id']}/messages", {"body": "late"})
    assert code(closed) == "topic_archived"


def test_the_event_stream_carries_messages_typing_and_profiles_in_order() -> None:
    hub, org, channel = org_with_two()
    start = events(hub, "a_bob", org)
    assert start["items"] == []
    assert start["reset"] is False

    say(hub, "a_own", channel, "hello")
    hub.send("a_own", "POST", f"/v1/channels/{channel}/typing", {})
    hub.send("a_own", "PATCH", "/v1/me/profile", {"about": "here"})
    page = events(hub, "a_bob", org, start["cursor"])
    kinds = [item["kind"] for item in page["items"]]
    assert kinds[:2] == ["message", "typing"]
    assert "profile" in kinds
    assert page["items"][0]["message"]["body"] == "hello"

    assert events(hub, "a_bob", org, page["cursor"])["items"] == []
    assert events(hub, "a_eve", org, None) is not None
    assert hub.send("a_eve", "GET", f"/v1/orgs/{org}/events").status_code == 404


def test_a_thing_changed_twice_is_told_once_as_it_is_now() -> None:
    hub, org, channel = org_with_two()
    start = events(hub, "a_bob", org)["cursor"]
    sent = say(hub, "a_own", channel, "draft").json()
    say(hub, "a_own", channel, "other")
    hub.send("a_own", "PATCH", f"/v1/messages/{sent['id']}", {"body": "final"})
    for _ in range(2):
        hub.send("a_own", "POST", f"/v1/channels/{channel}/typing", {})

    page = events(hub, "a_bob", org, start)["items"]
    said = [(item["kind"], item.get("message", {}).get("body")) for item in page]
    # In the order of the last changes; typing notes each as sent.
    assert said == [("message", "other"), ("message", "final"), ("typing", None), ("typing", None)]


def test_a_long_backlog_comes_in_pages_and_nothing_is_skipped() -> None:
    hub, org, channel = org_with_two()
    cursor = events(hub, "a_bob", org)["cursor"]
    for index in range(501):
        say(hub, "a_own", channel, f"m{index}")
    first = events(hub, "a_bob", org, cursor)
    second = events(hub, "a_bob", org, first["cursor"])
    bodies = [item["message"]["body"] for item in first["items"] + second["items"]]
    assert (len(first["items"]), bodies) == (500, [f"m{index}" for index in range(501)])


def test_a_cursor_older_than_the_hub_keeps_asks_for_a_reload() -> None:
    hub, org, channel = org_with_two()
    start = events(hub, "a_bob", org)
    for n in range(1005):
        say(hub, "a_own", channel, f"m{n}")
    page = events(hub, "a_bob", org, start["cursor"])
    assert page["reset"] is True
    assert page["items"] == []


def test_a_waiting_ask_answers_as_soon_as_something_happens() -> None:
    import threading
    import time

    hub, org, channel = org_with_two()
    start = events(hub, "a_bob", org)
    answer: dict[str, Any] = {}

    def wait() -> None:
        began = time.monotonic()
        path = f"/v1/orgs/{org}/events?after={start['cursor']}&wait=10"
        answer["page"] = hub.send("a_bob", "GET", path).json()
        answer["took"] = time.monotonic() - began

    waiting = threading.Thread(target=wait)
    waiting.start()
    time.sleep(0.3)
    say(hub, "a_own", channel, "ping")
    waiting.join(timeout=5)
    assert not waiting.is_alive()
    assert answer["page"]["items"][0]["message"]["body"] == "ping"
    assert answer["took"] < 3


PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
    "+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def test_a_picture_or_a_voice_message_is_uploaded_then_sent_once() -> None:
    hub, _, channel = org_with_two()
    upload = f"/v1/channels/{channel}/attachments"
    picture = hub.send(
        "a_own",
        "POST",
        upload,
        {"kind": "image", "name": "a.png", "mime": "image/png", "data": PNG},
    )
    assert picture.status_code == 201
    image = picture.json()
    assert (image["kind"], image["size"]) == ("image", 70)
    voice = hub.send(
        "a_own",
        "POST",
        upload,
        {
            "kind": "audio",
            "name": "voice.webm",
            "mime": "audio/webm",
            "data": "AAAA",
            "duration_s": 3.5,
            "waveform": [10, 80, 40],
        },
    ).json()

    sent = say(hub, "a_own", channel, "", attachments=[image["id"], voice["id"]])
    assert sent.status_code == 201
    assert [item["kind"] for item in sent.json()["attachments"]] == ["image", "audio"]
    assert code(say(hub, "a_own", channel, "again", attachments=[image["id"]])) == "attachment_sent"
    assert code(say(hub, "a_bob", channel, "", attachments=[voice["id"]])) in (
        "bad_attachment",
        "attachment_sent",
    )
    assert say(hub, "a_own", channel, "").status_code == 422

    shown = hub.send("a_bob", "GET", f"/v1/attachments/{image['id']}").json()
    assert (shown["mime"], shown["data"]) == ("image/png", PNG)
    assert hub.send("a_eve", "GET", f"/v1/attachments/{image['id']}").status_code == 404
    bad = {"kind": "file", "name": "x", "mime": "text/plain", "data": "!!!!"}
    assert code(hub.send("a_own", "POST", upload, bad)) == "bad_attachment"


def put(hub: Hub, who: str, channel: str) -> Any:
    body = {"kind": "image", "name": "a.png", "mime": "image/png", "data": PNG}
    return hub.send(who, "POST", f"/v1/channels/{channel}/attachments", body)


def test_an_unsent_upload_is_its_uploaders_and_not_kept_for_ever() -> None:
    hub, _, channel = org_with_two()
    file = f"/v1/attachments/{put(hub, 'a_own', channel).json()['id']}"
    assert hub.send("a_own", "GET", file).status_code == 200
    assert hub.send("a_bob", "GET", file).status_code == 404
    for _ in range(19):
        assert put(hub, "a_own", channel).status_code == 201
    assert code(put(hub, "a_own", channel)) == "too_many_unsent"
    hub.now += timedelta(hours=25)
    assert put(hub, "a_own", channel).status_code == 201
    assert hub.send("a_own", "GET", file).status_code == 404


def test_a_pages_files_open_to_its_readers_and_stay_with_it() -> None:
    hub, _, channel = org_with_two()
    pages = f"/v1/channels/{channel}/context"

    def page(who: str, *files: str) -> Any:
        body = " ".join(f"![a](plural-attachment:{name})" for name in files)
        return hub.send(who, "POST", pages, {"title": "Map", "body": body}).json()

    def seen(who: str, name: str) -> int:
        return hub.send(who, "GET", f"/v1/attachments/{name}").status_code

    mine, theirs, said = (
        put(hub, who, channel).json()["id"] for who in ("a_own", "a_bob", "a_own")
    )
    message = say(hub, "a_own", channel, "", attachments=[said]).json()["id"]
    shown = page("a_own", mine, theirs, said)
    # Naming somebody else's unsent file shows it to nobody.
    assert (seen("a_bob", mine), seen("a_own", theirs)) == (200, 404)
    hub.now += timedelta(hours=25)
    put(hub, "a_own", channel)
    hub.send("a_own", "DELETE", f"/v1/messages/{message}")
    assert (seen("a_bob", mine), seen("a_bob", said)) == (200, 200)

    hub.send("a_own", "PATCH", f"/v1/context/{shown['id']}", {"status": "archived"})
    assert hub.send("a_own", "DELETE", f"/v1/context/{shown['id']}").status_code == 204
    assert (seen("a_own", mine), seen("a_own", said)) == (404, 404)


def test_who_is_removed_while_waiting_hears_no_more() -> None:
    import threading
    import time

    hub, org, channel = org_with_two()
    path = f"/v1/orgs/{org}/events?after={events(hub, 'a_bob', org)['cursor']}&wait=10"
    got: list[int] = []
    waiting = threading.Thread(
        target=lambda: got.append(hub.send("a_bob", "GET", path).status_code)
    )
    waiting.start()
    time.sleep(0.3)
    assert hub.remove("a_own", org, "a_bob").status_code == 204
    say(hub, "a_own", channel, "just us now")
    waiting.join(timeout=5)
    assert got == [404]


def test_a_profile_takes_a_banner_picture_and_a_theme() -> None:
    hub = Hub()
    hub.org("a_own")
    banner = f"data:image/png;base64,{PNG}"
    body = {"banner_image": banner, "theme": ["#112233", "#445566"]}
    changed = hub.send("a_own", "PATCH", "/v1/me/profile", body).json()
    assert (changed["banner_image"], changed["theme"]) == (banner, ["#112233", "#445566"])
    bad = {"theme": ["#112233"]}
    assert hub.send("a_own", "PATCH", "/v1/me/profile", bad).status_code == 422
