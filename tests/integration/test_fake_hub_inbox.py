"""The inbox between colleagues on the public fake (ADR 0026)."""

from datetime import timedelta
from typing import Any

from tests.integration.test_fake_hub_chat import events
from tests.integration.test_fake_hub_orgs import START, Hub, code


def team() -> tuple[Hub, str]:
    hub = Hub()
    org = hub.org("a_own")
    hub.add("a_own", org, "a_col")
    return hub, org


def send(hub: Hub, who: str, org: str, to: str, kind: str = "ask", **more: object) -> Any:
    body = {"organization_id": org, "to_account": to, "kind": kind, "text": "look at it", **more}
    return hub.send(who, "POST", "/v1/inbox/items", body)


def inbox(hub: Hub, who: str, state: str | None = None) -> list[Any]:
    path = "/v1/inbox" if state is None else f"/v1/inbox?state={state}"
    return hub.send(who, "GET", path).json()["items"]


def act(hub: Hub, who: str, item: str, **body: object) -> Any:
    return hub.send(who, "POST", f"/v1/inbox/items/{item}/actions", body)


def test_an_item_waits_for_an_addressee_who_is_not_online() -> None:
    hub, org = team()
    made = send(hub, "a_own", org, "a_col", attachments=[{"type": "quote", "text": "def f(): ..."}])
    assert made.status_code == 201
    assert made.json()["from_account"] == "a_own"

    hub.now += timedelta(days=2)
    (waiting,) = inbox(hub, "a_col")
    assert (waiting["id"], waiting["state"], waiting["kind"]) == (made.json()["id"], "new", "ask")
    assert inbox(hub, "a_own") == [], "the sender's own inbox does not hold what they sent"


def test_nothing_is_sent_outside_the_organization_or_to_oneself() -> None:
    hub, org = team()
    assert hub.send("a_out", "POST", "/v1/orgs", {"name": "Other"}).status_code == 201
    assert send(hub, "a_out", org, "a_col").status_code == 404
    assert send(hub, "a_own", org, "a_out").status_code == 404
    assert send(hub, "a_own", org, "a_own").status_code == 404
    assert inbox(hub, "a_col") == []


def test_the_sender_is_whoever_signed_never_the_body() -> None:
    hub, org = team()
    assert send(hub, "a_own", org, "a_col", from_account="a_col").status_code == 422
    assert send(hub, "a_own", org, "a_col", kind="order").status_code == 422


def test_a_room_that_is_not_shared_cannot_be_attached() -> None:
    hub, org = team()
    channel = hub.channel("a_own", org).json()["id"]
    assert hub.publish("a_own", channel, "r_open").status_code == 201
    ref = {"type": "room", "channel_id": channel, "room_id": "r_open"}
    assert send(hub, "a_own", org, "a_col", attachments=[ref]).status_code == 201
    private = {**ref, "room_id": "r_private"}
    refused = send(hub, "a_own", org, "a_col", attachments=[private])
    assert code(refused) == "private_room"
    card = {"type": "card", "room_id": "r_private", "text": "what it does"}
    assert code(send(hub, "a_own", org, "a_col", attachments=[card])) == "private_room"


def test_the_same_request_twice_makes_one_item() -> None:
    hub, org = team()
    headers = {"x-plural-fake-account": "a_own", "idempotency-key": "twice-over-1"}
    body = {"organization_id": org, "to_account": "a_col", "kind": "message", "text": "hi"}
    first = hub.client.post("/v1/inbox/items", headers=headers, json=body)
    again = hub.client.post("/v1/inbox/items", headers=headers, json=body)
    assert first.json() == again.json()
    assert len(inbox(hub, "a_col")) == 1
    bare = hub.client.post("/v1/inbox/items", headers={"x-plural-fake-account": "a_own"}, json=body)
    assert code(bare) == "idempotency_key_required"


def test_only_the_addressee_acts_and_only_the_sender_withdraws() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col").json()["id"]
    assert act(hub, "a_own", item, verb="accept").status_code == 404
    assert act(hub, "a_col", item, verb="withdraw").status_code == 404
    assert act(hub, "a_col", item, verb="seen").json()["state"] == "seen"
    assert act(hub, "a_own", item, verb="withdraw").json()["state"] == "withdrawn"
    assert code(act(hub, "a_col", item, verb="accept")) == "bad_state"

    later = send(hub, "a_own", org, "a_col").json()["id"]
    soon = (hub.now + timedelta(hours=1)).isoformat()
    assert act(hub, "a_col", later, verb="snooze", snooze_until=soon).json()["state"] == "snoozed"
    assert act(hub, "a_own", later, verb="withdraw").json()["state"] == "withdrawn"

    started = send(hub, "a_own", org, "a_col").json()["id"]
    assert act(hub, "a_col", started, verb="accept").json()["state"] == "accepted"
    assert code(act(hub, "a_own", started, verb="withdraw")) == "bad_state"


def test_an_action_must_fit_its_verb() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col").json()["id"]
    assert act(hub, "a_col", item, verb="snooze").status_code == 422
    assert act(hub, "a_col", item, verb="answer").status_code == 422
    assert act(hub, "a_col", item, verb="accept", text="x").status_code == 422
    past = (START - timedelta(hours=1)).isoformat()
    assert code(act(hub, "a_col", item, verb="snooze", snooze_until=past)) == "bad_time"


def test_a_snoozed_item_comes_back() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col").json()["id"]
    until = (START + timedelta(hours=3)).isoformat()
    assert act(hub, "a_col", item, verb="snooze", snooze_until=until).json()["state"] == "snoozed"
    assert [i["id"] for i in inbox(hub, "a_col", "snoozed")] == [item]
    assert inbox(hub, "a_col", "new") == []

    hub.now += timedelta(hours=4)
    assert [i["id"] for i in inbox(hub, "a_col", "new")] == [item]
    assert inbox(hub, "a_col", "snoozed") == []


def test_an_answer_goes_back_to_the_sender_as_a_message() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col").json()["id"]
    done = act(hub, "a_col", item, verb="answer", text="the handler is in auth.py").json()
    assert (done["state"], done["result"]) == ("answered", "the handler is in auth.py")

    (reply,) = inbox(hub, "a_own")
    assert (reply["kind"], reply["from_account"], reply["text"]) == (
        "message",
        "a_col",
        "the handler is in auth.py",
    )
    assert code(act(hub, "a_col", item, verb="decline")) == "bad_state"


def test_a_declined_task_tells_the_sender_why() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col", "task").json()["id"]
    declined = act(hub, "a_col", item, verb="decline", text="busy this week").json()
    assert declined["state"] == "declined"
    assert inbox(hub, "a_own")[0]["text"] == "busy this week"


def test_an_item_is_passed_only_to_another_member() -> None:
    hub, org = team()
    hub.add("a_own", org, "a_third")
    item = send(hub, "a_own", org, "a_col", "task").json()["id"]
    assert code(act(hub, "a_col", item, verb="pass_on", pass_to_account="a_own")) == "bad_target"
    assert code(act(hub, "a_col", item, verb="pass_on", pass_to_account="a_col")) == "bad_target"
    assert act(hub, "a_col", item, verb="pass_on", pass_to_account="a_nobody").status_code == 404

    assert act(hub, "a_col", item, verb="pass_on", pass_to_account="a_third").status_code == 200
    (passed,) = inbox(hub, "a_third")
    assert (passed["from_account"], passed["kind"], passed["state"]) == ("a_own", "task", "new")
    assert inbox(hub, "a_col", "declined")[0]["result"] == "Passed on"


def test_work_is_done_only_after_it_is_accepted() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col", "task").json()["id"]
    assert code(act(hub, "a_col", item, verb="done")) == "bad_state"
    assert act(hub, "a_col", item, verb="accept").status_code == 200
    assert act(hub, "a_col", item, verb="done", text="merged").json()["state"] == "done"
    assert inbox(hub, "a_own")[0]["text"] == "merged"


def test_one_sender_cannot_flood_one_person() -> None:
    hub, org = team()
    ids = [send(hub, "a_own", org, "a_col").json()["id"] for _ in range(20)]
    assert code(send(hub, "a_own", org, "a_col")) == "open_limit"
    assert send(hub, "a_col", org, "a_own").status_code == 201, "the other way is its own count"

    for item in ids:
        assert act(hub, "a_col", item, verb="decline").status_code == 200
    for _ in range(2):
        for _ in range(20):
            assert send(hub, "a_own", org, "a_col").status_code == 201
        for item in inbox(hub, "a_col", "new"):
            act(hub, "a_col", item["id"], verb="decline")
    assert code(send(hub, "a_own", org, "a_col")) == "daily_limit"

    hub.now += timedelta(days=1, minutes=1)
    assert send(hub, "a_own", org, "a_col").status_code == 201


def test_answering_never_uses_up_the_answerers_own_room_to_write_to_the_asker() -> None:
    hub, org = team()
    for _ in range(20):
        item = send(hub, "a_own", org, "a_col").json()["id"]
        assert act(hub, "a_col", item, verb="answer", text="here").status_code == 200
    assert len(inbox(hub, "a_own")) == 20, "twenty replies wait for the asker"
    assert send(hub, "a_col", org, "a_own").status_code == 201


def test_passing_an_item_on_does_not_get_past_the_limit_of_the_third() -> None:
    hub, org = team()
    hub.add("a_own", org, "a_third")
    for number in range(15):
        who = f"a_s{number:02d}"
        hub.add("a_own", org, who)
        for _ in range(20):
            assert send(hub, who, org, "a_third", "message").status_code == 201
    item = send(hub, "a_own", org, "a_col", "task").json()["id"]
    refused = act(hub, "a_col", item, verb="pass_on", pass_to_account="a_third")
    assert (refused.status_code, code(refused)) == (429, "inbox_full")
    assert inbox(hub, "a_col", "new")[0]["id"] == item


def test_an_inbox_takes_only_so_many_open_items() -> None:
    hub, org = team()
    for number in range(15):
        who = f"a_s{number:02d}"
        hub.add("a_own", org, who)
        for _ in range(20):
            assert send(hub, who, org, "a_col", "message").status_code == 201
    hub.add("a_own", org, "a_late")
    assert code(send(hub, "a_late", org, "a_col")) == "inbox_full"


def test_only_the_two_people_are_told_of_an_item() -> None:
    hub, org = team()
    hub.add("a_own", org, "a_third")
    cursors = {who: events(hub, who, org)["cursor"] for who in ("a_own", "a_col", "a_third")}
    item = send(hub, "a_own", org, "a_col").json()["id"]
    act(hub, "a_col", item, verb="accept")
    told = {
        who: [e for e in events(hub, who, org, at)["items"] if e["kind"] == "inbox"]
        for who, at in cursors.items()
    }
    for who in ("a_own", "a_col"):
        assert [(e["item"]["id"], e["item"]["state"]) for e in told[who]] == [(item, "accepted")]
    assert told["a_third"] == []


def test_a_message_is_put_away_without_a_word_back() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col", "message").json()["id"]
    assert code(act(hub, "a_col", item, verb="decline")) == "bad_state"
    assert act(hub, "a_col", item, verb="done").json()["state"] == "done"
    assert inbox(hub, "a_own") == []


def test_a_reply_says_what_it_answers() -> None:
    hub, org = team()
    item = send(hub, "a_own", org, "a_col").json()["id"]
    act(hub, "a_col", item, verb="answer", text="auth.py")
    (reply,) = inbox(hub, "a_own")
    assert reply["attachments"] == [{"type": "quote", "text": "look at it", "source": "ask"}]


def test_leaving_the_organization_takes_the_items_along() -> None:
    hub, org = team()
    send(hub, "a_own", org, "a_col")
    assert hub.send("a_col", "DELETE", f"/v1/orgs/{org}/members/a_col").status_code == 204
    assert inbox(hub, "a_col") == []


def sent(hub: Hub, who: str) -> list[Any]:
    return hub.send(who, "GET", "/v1/inbox/sent").json()["items"]


def test_a_handoff_is_its_own_kind() -> None:
    hub, org = team()
    made = send(hub, "a_own", org, "a_col", kind="handoff")
    assert made.status_code == 201
    assert [item["kind"] for item in inbox(hub, "a_col")] == ["handoff"]


def test_the_sender_follows_what_they_sent_and_never_sees_a_snooze() -> None:
    hub, org = team()
    asked = send(hub, "a_own", org, "a_col").json()
    told = send(hub, "a_own", org, "a_col", kind="handoff").json()
    assert [i["id"] for i in sent(hub, "a_own")] == [asked["id"], told["id"]]
    assert sent(hub, "a_col") == [], "what came to me is not what I sent"

    later = (START + timedelta(days=1)).isoformat()
    assert act(hub, "a_col", told["id"], verb="snooze", snooze_until=later).status_code == 200
    assert (
        act(hub, "a_col", asked["id"], verb="answer", text="it reads the token").status_code == 200
    )
    states = {i["id"]: (i["state"], i["snoozed_until"]) for i in sent(hub, "a_own")}
    assert states == {asked["id"]: ("answered", None), told["id"]: ("seen", None)}
    # The hub's reply is the answerer's, but it is no send of theirs to follow.
    assert sent(hub, "a_col") == []
