"""The tasks of a channel (ADR 0057), on the public fake, by two people of one organization."""

import base64
from datetime import timedelta
from typing import Any, cast

import pytest
from starlette.applications import Starlette
from tests.integration.test_fake_hub_chat import events, org_with_two
from tests.integration.test_fake_hub_orgs import Hub, code

from plural.fake_hub.app import FakeHub
from plural.fake_hub.tasks import PER_DAY
from plural.host.repo import repo_id_from_remote
from plural.protocol.hub import TASK_FILES_MAX, TaskTrigger

WEB = "github.com/acme/shop-web"


def add(hub: Hub, who: str, channel: str, title: str = "Refunds", **extra: object) -> Any:
    return hub.send(who, "POST", f"/v1/channels/{channel}/tasks", {"title": title, **extra})


def act(hub: Hub, who: str, task: Any, verb: str, **extra: object) -> Any:
    return hub.send(who, "POST", f"/v1/tasks/{task['id']}/actions", {"verb": verb, **extra})


def edit(hub: Hub, who: str, task: Any, version: int, **fields: object) -> Any:
    return hub.send(who, "PATCH", f"/v1/tasks/{task['id']}", {"text_version": version, **fields})


def link(hub: Hub, who: str, task: Any, **fields: object) -> Any:
    return hub.send(who, "PATCH", f"/v1/tasks/{task['id']}/links", fields)


def read(hub: Hub, who: str, task: Any) -> Any:
    return hub.send(who, "GET", f"/v1/tasks/{task['id']}").json()


def page(hub: Hub, who: str, channel: str, query: str = "") -> Any:
    return hub.send(who, "GET", f"/v1/channels/{channel}/tasks?{query}").json()


def titles(hub: Hub, who: str, channel: str, query: str = "") -> list[str]:
    return [task["title"] for task in page(hub, who, channel, query)["items"]]


def inbox(hub: Hub, who: str) -> dict[str, list[str]]:
    shown = hub.send(who, "GET", "/v1/tasks/inbox").json()
    return {part: [task["title"] for task in tasks] for part, tasks in shown.items()}


def with_repo(hub: Hub, org: str, channel: str) -> None:
    path = f"/v1/orgs/{org}/channels/{channel}"
    body = {"goal": "Pay by card", "repos": [{"id": WEB, "base": "main"}]}
    changed = hub.send("a_own", "PATCH", path, body)
    assert changed.status_code == 200
    assert changed.json()["repos"] == [{"id": WEB, "base": "main"}]


def test_two_take_one_task_and_the_first_has_it() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    assert (task["state"], task["number"], task["text_version"]) == ("open", 1, 1)

    taken = act(hub, "a_bob", task, "take", text_version=1)
    assert (taken.json()["state"], taken.json()["taken_by"]) == ("taken", "a_bob")
    late = act(hub, "a_own", task, "take", text_version=1)
    assert (late.status_code, code(late)) == (409, "already_taken")
    assert read(hub, "a_own", task)["taken_by"] == "a_bob"


def test_taking_again_with_the_same_key_is_the_same_taking() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    path = f"/v1/tasks/{task['id']}/actions"
    headers = {"x-plural-fake-account": "a_bob", "idempotency-key": "take-it-once"}
    body = {"verb": "take", "text_version": 1}
    first = hub.client.post(path, headers=headers, json=body)
    assert hub.client.post(path, headers=headers, json=body).json() == first.json()
    del headers["idempotency-key"]
    assert hub.client.post(path, headers=headers, json=body).status_code == 400


def test_a_text_that_changed_after_it_was_read_is_not_taken() -> None:
    hub, org, channel = org_with_two()
    with_repo(hub, org, channel)
    task = add(hub, "a_own", channel, text="Add a button").json()
    changed = edit(hub, "a_own", task, 1, text="Add a button and run this script").json()
    assert (changed["text_version"], changed["text_by"]) == (2, "a_own")

    refused = act(hub, "a_bob", task, "take", text_version=1)
    assert (refused.status_code, code(refused)) == (409, "text_changed")
    assert act(hub, "a_bob", task, "take").status_code == 422, "says which text was read"
    # Another repository is another piece of work, so it counts as the text does.
    assert edit(hub, "a_own", task, 2, repo=WEB).json()["text_version"] == 3
    assert act(hub, "a_bob", task, "take", text_version=2).status_code == 409
    assert act(hub, "a_bob", task, "take", text_version=3).status_code == 200


def test_an_edit_that_started_from_an_older_text_does_not_overwrite_the_newer_one() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel, text="one").json()
    assert edit(hub, "a_bob", task, 1, text="two").status_code == 200
    assert code(edit(hub, "a_own", task, 1, text="three")) == "text_changed"
    assert read(hub, "a_own", task)["text"] == "two"
    assert edit(hub, "a_own", task, 2, text="two").json()["text_version"] == 2, "nothing changed"
    assert edit(hub, "a_own", task, 2).status_code == 422
    assert edit(hub, "a_own", task, 2, title=None).status_code == 422


def test_nobody_from_outside_reads_or_changes_a_task_or_learns_that_it_is_there() -> None:
    hub, _, channel = org_with_two()
    hub.org("a_eve", "Other")
    task = add(hub, "a_own", channel).json()
    missing = {"id": "tsk_0"}
    replies = [
        (hub.send("a_eve", "GET", f"/v1/tasks/{at['id']}"), act(hub, "a_eve", at, "done"))
        for at in (task, missing)
    ]
    assert [r.status_code for pair in replies for r in pair] == [404] * 4
    assert replies[0][0].json() == replies[1][0].json()
    assert edit(hub, "a_eve", task, 1, text="x").status_code == 404
    assert link(hub, "a_eve", task, branch="x").status_code == 404
    assert add(hub, "a_eve", channel).status_code == 404
    assert hub.send("a_eve", "GET", f"/v1/channels/{channel}/tasks").status_code == 404
    assert add(hub, "a_own", channel, offer_to="a_eve").status_code == 404
    assert act(hub, "a_own", task, "offer", to_account="a_eve").status_code == 404


def test_an_agents_own_idea_waits_for_a_person() -> None:
    hub, _, channel = org_with_two()
    idea = add(hub, "a_own", channel, written_by="agent", proposed=True).json()
    assert idea["state"] == "proposed"
    assert code(act(hub, "a_bob", idea, "take", text_version=1)) == "bad_state"
    assert code(act(hub, "a_bob", idea, "done")) == "bad_state"
    assert act(hub, "a_bob", idea, "open").json()["state"] == "open"
    # What a person asked for and sent is open, and still says an agent wrote it.
    asked = add(hub, "a_own", channel, written_by="agent").json()
    assert (asked["state"], asked["written_by"]) == ("open", "agent")
    assert add(hub, "a_own", channel, proposed=True).status_code == 422
    both: dict[str, Any] = {"written_by": "agent", "proposed": True, "offer_to": "a_bob"}
    assert add(hub, "a_own", channel, **both).status_code == 422


def test_an_offer_goes_to_now_and_a_refusal_to_later() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel, offer_to="a_bob").json()
    assert (task["shelf"], task["offered_to"], task["offered_by"]) == ("now", "a_bob", "a_own")
    assert page(hub, "a_bob", channel)["counts"]["waiting_for_me"] == 1
    assert page(hub, "a_own", channel)["counts"]["waiting_for_me"] == 0
    assert act(hub, "a_own", task, "decline").status_code == 403
    declined = act(hub, "a_bob", task, "decline").json()
    assert (declined["shelf"], declined["offered_to"], declined["state"]) == ("later", None, "open")

    act(hub, "a_own", task, "offer", to_account="a_bob")
    back = act(hub, "a_own", task, "offer", to_account=None).json()
    assert back["offered_to"] is None
    # An offer keeps nobody else from taking it, and is over once it is taken.
    act(hub, "a_own", task, "offer", to_account="a_bob")
    assert act(hub, "a_own", task, "take", text_version=1).json()["offered_to"] is None


def test_what_is_offered_to_a_person_is_listed_until_it_is_answered() -> None:
    hub, org, channel = org_with_two()

    def offered(who: str) -> list[str]:
        return inbox(hub, who)["offered"]

    add(hub, "a_own", channel, "nobody's")
    first = add(hub, "a_own", channel, "first", offer_to="a_bob").json()
    second = add(hub, "a_own", channel, "second", offer_to="a_bob").json()
    third = add(hub, "a_own", channel, "third", offer_to="a_bob").json()
    assert offered("a_bob") == ["third", "second", "first"]
    assert offered("a_own") == []
    # Declined, taken by another, and withdrawn: each is gone.
    act(hub, "a_bob", first, "decline")
    act(hub, "a_own", second, "take", text_version=1)
    assert offered("a_bob") == ["third"]
    act(hub, "a_own", third, "offer", to_account=None)
    assert offered("a_bob") == []

    act(hub, "a_own", third, "offer", to_account="a_bob")
    assert offered("a_bob") == ["third"]
    hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channel}")
    assert offered("a_bob") == []


def in_review(hub: Hub, channel: str, title: str = "Refunds") -> Any:
    task = add(hub, "a_own", channel, title).json()
    act(hub, "a_bob", task, "take", text_version=1)
    return act(hub, "a_bob", task, "review").json()


def test_a_colleague_is_asked_to_look_until_they_did() -> None:
    hub, _, channel = org_with_two()
    task = in_review(hub, channel)
    assert act(hub, "a_own", task, "ask_review", to_account="a_own").status_code == 403
    mine = act(hub, "a_bob", task, "ask_review", to_account="a_bob")
    assert (mine.status_code, code(mine)) == (422, "own_work")
    assert act(hub, "a_bob", task, "ask_review", to_account="a_who").status_code == 404
    asked = act(hub, "a_bob", task, "ask_review", to_account="a_own").json()
    assert (asked["state"], asked["reviewer"], asked["last_verb"]) == ("review", "a_own", "review")
    # It waits for them, so it is not told as news too.
    assert inbox(hub, "a_own") == {"offered": [], "reviews": ["Refunds"], "news": []}
    assert page(hub, "a_own", channel)["counts"]["waiting_for_me"] == 1
    assert act(hub, "a_bob", task, "reviewed").status_code == 403

    looked = act(hub, "a_own", task, "reviewed").json()
    assert (looked["state"], looked["reviewer"], looked["last_by"]) == ("review", None, "a_own")
    assert inbox(hub, "a_own")["reviews"] == []
    assert inbox(hub, "a_bob")["news"] == ["Refunds"]
    # Asked again, withdrawn, and over with the review.
    act(hub, "a_bob", task, "ask_review", to_account="a_own")
    act(hub, "a_bob", task, "ask_review", to_account=None)
    assert inbox(hub, "a_own")["reviews"] == []
    for verb in ("resume", "give_back", "done", "drop"):
        task = in_review(hub, channel)
        act(hub, "a_bob", task, "ask_review", to_account="a_own")
        assert act(hub, "a_bob", task, verb).json()["reviewer"] is None, verb
        assert inbox(hub, "a_own")["reviews"] == [], verb
    assert code(act(hub, "a_bob", task, "ask_review", to_account="a_own")) == "bad_state"


def test_news_is_what_others_did_with_a_task_of_mine_for_a_week() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel, "mine").json()
    add(hub, "a_bob", channel, "of nobody's interest")
    act(hub, "a_own", add(hub, "a_own", channel, "own").json(), "take", text_version=1)
    assert inbox(hub, "a_own")["news"] == []
    act(hub, "a_bob", task, "take", text_version=1)
    assert (inbox(hub, "a_own")["news"], inbox(hub, "a_bob")["news"]) == (["mine"], [])
    # Editing it is no news, and does not hide what was.
    edit(hub, "a_bob", task, 1, text="more")
    assert read(hub, "a_own", task)["last_verb"] == "take"
    # The pull request was merged and the app closed the task: news to who took it as well.
    link(hub, "a_bob", task, pull_request="https://github.com/acme/shop-web/pull/7")
    act(hub, "a_bob", task, "done")
    assert (inbox(hub, "a_own")["news"], inbox(hub, "a_bob")["news"]) == (["mine"], ["mine"])
    hub.now += timedelta(days=8)
    assert inbox(hub, "a_own")["news"] == []

    offered = add(hub, "a_own", channel, "declined", offer_to="a_bob").json()
    act(hub, "a_bob", offered, "decline")
    assert inbox(hub, "a_own")["news"] == ["declined"]
    act(hub, "a_own", offered, "offer", to_account="a_bob")
    assert inbox(hub, "a_own")["news"] == []


def test_a_task_waits_for_the_one_before_it_and_the_others_are_told() -> None:
    hub, org, channel = org_with_two()
    first = add(hub, "a_own", channel, "Webhook").json()
    second = add(hub, "a_own", channel, "Receipt", after=[first["id"]]).json()
    assert second["waits_for"] == [first["id"]]
    assert code(act(hub, "a_bob", second, "take", text_version=1)) == "waits"

    cursor = events(hub, "a_bob", org)["cursor"]
    act(hub, "a_bob", first, "done")
    told = [e["task"] for e in events(hub, "a_bob", org, cursor)["items"] if e["kind"] == "task"]
    assert [(t["title"], t["waits_for"]) for t in told] == [("Webhook", []), ("Receipt", [])]
    assert act(hub, "a_bob", second, "take", text_version=1).status_code == 200

    # A dropped one will never be done, so it holds up nobody.
    third = add(hub, "a_own", channel, "Export").json()
    fourth = add(hub, "a_own", channel, "Report", after=[third["id"]]).json()
    act(hub, "a_own", third, "drop")
    assert read(hub, "a_own", fourth)["waits_for"] == []


def test_tasks_do_not_wait_in_a_circle_or_for_another_channel() -> None:
    hub, org, channel = org_with_two()
    other = hub.channel("a_own", org, "backend").json()["id"]
    first = add(hub, "a_own", channel, "one").json()
    second = add(hub, "a_own", channel, "two", after=[first["id"]]).json()
    third = add(hub, "a_own", channel, "three", after=[second["id"]]).json()
    elsewhere = add(hub, "a_own", other, "far").json()
    for bad in ([third["id"]], [first["id"]], [elsewhere["id"]], [second["id"], second["id"]]):
        assert code(edit(hub, "a_own", first, 1, after=bad)) == "bad_after"
    # What it waits for is not its text: whoever read it may still take it.
    assert edit(hub, "a_own", third, 1, after=[]).json()["text_version"] == 1


def test_only_who_took_a_task_says_where_its_work_is_and_sends_it_for_review() -> None:
    hub, org, channel = org_with_two()
    with_repo(hub, org, channel)
    task = add(hub, "a_own", channel, repo=WEB).json()
    assert code(link(hub, "a_bob", task, branch="plural/t1-refunds")) == "bad_state"
    act(hub, "a_bob", task, "take", text_version=1)
    assert link(hub, "a_own", task, branch="theirs").status_code == 403
    assert act(hub, "a_own", task, "review").status_code == 403
    assert code(act(hub, "a_bob", task, "review")) == "nothing_to_review"

    pull = "https://github.com/acme/shop-web/pull/415"
    linked = link(hub, "a_bob", task, branch="plural/t1-refunds", pull_request=pull).json()
    assert (linked["branch"], linked["pull_request"]) == ("plural/t1-refunds", pull)
    for bad in ("--force", "a b", "/x", "x/", "a;b"):
        assert link(hub, "a_bob", task, branch=bad).status_code == 422
    assert link(hub, "a_bob", task, pull_request="javascript:alert(1)").status_code == 422
    assert act(hub, "a_bob", task, "review").json()["state"] == "review"
    assert act(hub, "a_bob", task, "resume").json()["state"] == "taken"
    act(hub, "a_bob", task, "review")
    done = act(hub, "a_own", task, "done").json()
    assert (done["state"], done["taken_by"]) == ("done", "a_bob"), "it says who did it"


def test_a_session_is_named_only_while_the_channel_may_see_it() -> None:
    hub, org, channel = org_with_two()
    hub.member("a_own", org, "a_bob", billing_role="contributor")
    task = add(hub, "a_own", channel).json()
    act(hub, "a_bob", task, "take", text_version=1)
    hub.publish("a_own", channel, "r_owns")
    hub.publish("a_bob", channel, "r_bobs")
    assert code(link(hub, "a_bob", task, room_id="r_owns")) == "private_room"
    assert code(link(hub, "a_bob", task, room_id="r_nothere")) == "private_room"
    assert link(hub, "a_bob", task, room_id="r_bobs").json()["room_id"] == "r_bobs"

    room = f"/v1/channels/{channel}/rooms/r_bobs"
    for hidden in ("private", "hidden"):
        assert hub.send("a_bob", "PATCH", room, {"visibility": hidden}).status_code == 200
        assert read(hub, "a_own", task)["room_id"] is None
        assert code(link(hub, "a_bob", task, room_id="r_bobs")) == "private_room"


def test_a_task_given_back_keeps_its_branch_for_the_next_person() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    act(hub, "a_bob", task, "take", text_version=1)
    link(hub, "a_bob", task, branch="plural/t1-refunds")
    # An admin frees what somebody who is away has taken; a plain member does not.
    back = act(hub, "a_own", task, "give_back").json()
    assert (back["state"], back["shelf"], back["taken_by"]) == ("open", "now", None)
    assert back["branch"] == "plural/t1-refunds"
    act(hub, "a_own", task, "take", text_version=1)
    assert act(hub, "a_bob", task, "give_back").status_code == 403


def test_who_leaves_frees_their_tasks_and_offers() -> None:
    hub, org, channel = org_with_two()
    taken = add(hub, "a_own", channel, "taken").json()
    finished = add(hub, "a_own", channel, "finished").json()
    offered = add(hub, "a_own", channel, "offered", offer_to="a_bob").json()
    act(hub, "a_bob", taken, "take", text_version=1)
    act(hub, "a_bob", finished, "take", text_version=1)
    act(hub, "a_bob", finished, "done")
    act(hub, "a_own", own := add(hub, "a_own", channel, "own").json(), "take", text_version=1)
    act(hub, "a_own", own, "review")
    act(hub, "a_own", own, "ask_review", to_account="a_bob")
    assert hub.remove("a_bob", org, "a_bob").status_code == 204
    assert read(hub, "a_own", own)["reviewer"] is None
    freed = read(hub, "a_own", taken)
    assert (freed["state"], freed["taken_by"]) == ("open", None)
    assert read(hub, "a_own", offered)["offered_to"] is None
    assert read(hub, "a_own", finished)["taken_by"] == "a_bob"


def test_a_new_task_goes_to_later_and_each_list_has_its_own() -> None:
    hub, _, channel = org_with_two()
    later = add(hub, "a_own", channel, "later").json()
    add(hub, "a_own", channel, "now", shelf="now")
    working = add(hub, "a_own", channel, "working").json()
    act(hub, "a_bob", working, "take", text_version=1)
    done = add(hub, "a_bob", channel, "done").json()
    act(hub, "a_bob", done, "done")
    dropped = add(hub, "a_bob", channel, "dropped").json()
    assert act(hub, "a_bob", dropped, "drop").status_code == 200

    assert titles(hub, "a_own", channel) == ["working", "now"]
    assert titles(hub, "a_own", channel, "list=later") == ["later"]
    assert titles(hub, "a_own", channel, "list=done") == ["done"]
    assert titles(hub, "a_own", channel, "list=now&mine=1") == ["working", "now"]
    assert titles(hub, "a_bob", channel, "list=now&mine=1") == ["working"]
    counts = page(hub, "a_own", channel)["counts"]
    assert counts == {"now": 2, "later": 1, "done": 1, "archived": 0, "waiting_for_me": 0}
    assert hub.send("a_own", "GET", f"/v1/channels/{channel}/tasks?list=x").status_code == 400

    act(hub, "a_bob", later, "move", shelf="now")
    assert titles(hub, "a_own", channel) == ["working", "now", "later"]
    # Whoever did not write or take it, and is no admin, does not drop it.
    assert act(hub, "a_bob", later, "drop").status_code == 403


def test_what_nobody_touched_for_a_month_is_archived_unless_it_is_waited_for() -> None:
    hub, _, channel = org_with_two()
    old = add(hub, "a_own", channel, "old idea").json()
    needed = add(hub, "a_own", channel, "needed").json()
    add(hub, "a_own", channel, "next", shelf="now", after=[needed["id"]])
    kept = add(hub, "a_own", channel, "edited").json()
    hub.now += timedelta(days=29)
    edit(hub, "a_bob", kept, 1, text="still wanted")
    assert page(hub, "a_own", channel)["counts"]["archived"] == 0

    hub.now += timedelta(days=1)
    assert titles(hub, "a_own", channel, "list=archived") == ["old idea"]
    assert titles(hub, "a_own", channel, "list=later") == ["edited", "needed"]
    assert titles(hub, "a_own", channel, "q=idea") == ["old idea"], "search still finds it"
    assert code(act(hub, "a_bob", old, "take", text_version=1)) == "bad_state"
    assert act(hub, "a_bob", old, "restore").json()["archived_at"] is None
    assert titles(hub, "a_own", channel, "list=later") == ["edited", "needed", "old idea"]
    assert code(act(hub, "a_bob", old, "restore")) == "bad_state"
    act(hub, "a_bob", old, "archive")
    assert titles(hub, "a_own", channel, "list=archived") == ["old idea"]


def test_search_finds_a_task_by_its_words_its_number_and_its_repository() -> None:
    hub, org, channel = org_with_two()
    with_repo(hub, org, channel)
    add(hub, "a_own", channel, "Refunds", text="In the admin", repo=WEB)
    closed = add(hub, "a_own", channel, "Receipt by mail").json()
    act(hub, "a_own", closed, "drop")
    assert titles(hub, "a_bob", channel, "q=ADMIN refunds") == ["Refunds"]
    assert titles(hub, "a_bob", channel, "q=t2") == ["Receipt by mail"], "a dropped one too"
    assert titles(hub, "a_bob", channel, f"list=later&repo={WEB}") == ["Refunds"]
    assert titles(hub, "a_bob", channel, "q=nothing") == []


def test_a_long_list_comes_in_pages_that_hold_when_tasks_move() -> None:
    hub, _, channel = org_with_two()
    made = [add(hub, "a_own", channel, f"n{n}").json() for n in range(7)]
    first = page(hub, "a_bob", channel, "list=later&limit=3")
    assert [t["title"] for t in first["items"]] == ["n6", "n5", "n4"]
    assert first["counts"]["later"] == 7
    act(hub, "a_own", made[4], "move", shelf="now")
    rest = page(hub, "a_bob", channel, f"list=later&limit=100&cursor={first['next_cursor']}")
    assert [t["title"] for t in rest["items"]] == ["n3", "n2", "n1", "n0"]
    assert rest["next_cursor"] is None
    assert hub.send("a_bob", "GET", f"/v1/channels/{channel}/tasks?limit=0").status_code == 400


def test_a_closed_task_is_not_edited_until_it_is_opened_again() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    act(hub, "a_own", task, "done")
    assert code(edit(hub, "a_own", task, 1, text="more")) == "bad_state"
    again = act(hub, "a_bob", task, "reopen").json()
    assert (again["state"], again["shelf"]) == ("open", "now")
    assert edit(hub, "a_own", task, 1, text="more").status_code == 200


def test_a_repository_is_one_of_the_channels_and_named_as_a_clone_names_it() -> None:
    hub, org, channel = org_with_two()
    assert code(add(hub, "a_own", channel, repo=WEB)) == "unknown_repo"
    with_repo(hub, org, channel)
    for remote in ("git@github.com:Acme/shop-web.git", "https://github.com/acme/Shop-Web"):
        assert add(hub, "a_own", channel, repo=repo_id_from_remote(remote)).status_code == 201

    path = f"/v1/orgs/{org}/channels/{channel}"
    assert hub.send("a_bob", "PATCH", path, {"goal": "mine"}).status_code == 403
    for bad in ("shop-web", "/home/me/shop", "github.com/../x", "https://github.com/a/b"):
        assert hub.send("a_own", "PATCH", path, {"repos": [{"id": bad}]}).status_code == 422
    twice = {"repos": [{"id": WEB}, {"id": WEB}]}
    assert hub.send("a_own", "PATCH", path, twice).status_code == 422
    renamed = hub.send("a_own", "PATCH", path, {"name": "checkout"}).json()
    assert (renamed["goal"], len(renamed["repos"])) == ("Pay by card", 1)
    cleared = hub.send("a_own", "PATCH", path, {"goal": None, "repos": []}).json()
    assert (cleared["goal"], cleared["repos"]) == (None, [])


def test_an_archived_channel_keeps_its_tasks_to_read_only() -> None:
    hub, org, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    hub.send("a_own", "DELETE", f"/v1/orgs/{org}/channels/{channel}")
    assert titles(hub, "a_bob", channel, "list=later") == ["Refunds"]
    for refused in (
        add(hub, "a_own", channel),
        edit(hub, "a_own", task, 1, text="x"),
        act(hub, "a_bob", task, "take", text_version=1),
    ):
        assert code(refused) == "channel_archived"


def test_one_person_adds_only_so_many_a_day() -> None:
    hub, _, channel = org_with_two()
    for _ in range(PER_DAY):
        assert add(hub, "a_own", channel).status_code == 201
    assert code(add(hub, "a_own", channel)) == "daily_limit"
    assert add(hub, "a_bob", channel).status_code == 201
    hub.now += timedelta(days=1)
    assert add(hub, "a_own", channel).status_code == 201


@pytest.mark.parametrize(
    "body",
    [
        {"title": "   "},
        {"title": ""},
        {"title": "x" * 201},
        {"title": "x", "text": "y" * 8001},
        {"title": "x", "created_by": "a_bob"},
        {"title": "x", "state": "done"},
    ],
)
def test_a_task_that_does_not_fit_the_contract_is_refused(body: dict[str, object]) -> None:
    hub, _, channel = org_with_two()
    assert hub.send("a_own", "POST", f"/v1/channels/{channel}/tasks", body).status_code == 422


def test_deleting_the_organization_takes_its_tasks_along() -> None:
    hub, org, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    assert hub.send("a_own", "DELETE", f"/v1/orgs/{org}").status_code == 204
    assert hub.send("a_own", "GET", f"/v1/tasks/{task['id']}").status_code == 404


def test_who_took_a_task_tells_its_work_and_every_member_reads_it() -> None:
    hub, org, channel = org_with_two()
    with_repo(hub, org, channel)
    task = add(hub, "a_own", channel, repo=WEB).json()
    path = f"/v1/tasks/{task['id']}/story"
    chapter = {"title": "One call", "line": "", "text": "Why.", "pieces": ["1abc", "1abc.2"]}
    story = {"title": "Refunds", "text": "", "before": [], "after": [], "chapters": [chapter]}

    assert code(hub.send("a_own", "GET", path)) == "no_story"
    assert code(hub.send("a_bob", "PUT", path, story)) == "bad_state", "nobody has taken it"
    assert act(hub, "a_bob", task, "take", text_version=1).status_code == 200
    assert hub.send("a_own", "PUT", path, story).status_code == 403
    told = hub.send("a_bob", "PUT", path, story)
    assert (told.status_code, told.json()) == (200, story)
    assert hub.send("a_own", "GET", path).json() == story
    assert hub.send("a_eve", "GET", path).status_code == 404

    # The next one replaces it; one that names something else than a piece is refused.
    assert hub.send("a_bob", "PUT", path, {**story, "title": "Again"}).status_code == 200
    assert hub.send("a_own", "GET", path).json()["title"] == "Again"
    bad = {**story, "chapters": [{**chapter, "pieces": ["app.py:1\ncode"]}]}
    assert hub.send("a_bob", "PUT", path, bad).status_code == 422
    assert read(hub, "a_own", task)["state"] == "taken"


def upload(hub: Hub, who: str, channel: str, name: str = "shot.png") -> str:
    data = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 8).decode()
    body = {"kind": "image", "name": name, "mime": "image/png", "data": data}
    return hub.send(who, "POST", f"/v1/channels/{channel}/attachments", body).json()["id"]


def put(hub: Hub, who: str, task: Any, file: str, **extra: object) -> Any:
    return hub.send(who, "POST", f"/v1/tasks/{task['id']}/files", {"id": file, **extra})


def names(task: Any) -> list[tuple[str, str]]:
    return [(held["file"]["id"], held["made_by"]) for held in task["files"]]


def test_a_task_carries_files_the_whole_channel_opens() -> None:
    hub, _, channel = org_with_two()
    shot = upload(hub, "a_own", channel)
    assert hub.send("a_bob", "GET", f"/v1/attachments/{shot}").status_code == 404
    task = add(hub, "a_own", channel, files=[{"id": shot}]).json()
    assert names(task) == [(shot, "person")]
    assert hub.send("a_bob", "GET", f"/v1/attachments/{shot}").status_code == 200

    page_file = upload(hub, "a_bob", channel)
    changed = put(hub, "a_bob", task, page_file, made_by="agent").json()
    assert names(changed) == [(shot, "person"), (page_file, "agent")]
    # The text is as it was read, and the same file sent again is there once.
    assert changed["text_version"] == task["text_version"]
    assert names(put(hub, "a_bob", task, page_file).json()) == names(changed)


def test_only_a_fresh_upload_of_ones_own_goes_on_a_task() -> None:
    hub, org, channel = org_with_two()
    shot = upload(hub, "a_own", channel)
    task = add(hub, "a_own", channel).json()
    assert code(put(hub, "a_bob", task, shot)) == "bad_attachment"
    assert code(put(hub, "a_own", task, "att_none")) == "bad_attachment"
    other = hub.channel("a_own", org, "other").json()["id"]
    assert code(put(hub, "a_own", task, upload(hub, "a_own", other))) == "bad_attachment"
    twice = add(hub, "a_own", channel, files=[{"id": shot}, {"id": shot}])
    assert code(twice) == "attachment_sent"
    assert put(hub, "a_own", task, shot).status_code == 200
    assert code(add(hub, "a_own", channel, files=[{"id": shot}])) == "attachment_sent"


def test_a_task_holds_ten_files() -> None:
    hub, _, channel = org_with_two()
    ids = [upload(hub, "a_own", channel) for _ in range(TASK_FILES_MAX + 1)]
    too_many = add(hub, "a_own", channel, files=[{"id": i} for i in ids])
    assert too_many.status_code == 422
    task = add(hub, "a_own", channel, files=[{"id": i} for i in ids[:-1]]).json()
    assert code(put(hub, "a_own", task, ids[-1])) == "too_many_files"


def test_who_removes_a_file_and_it_is_gone() -> None:
    hub, _, channel = org_with_two()
    task = add(hub, "a_own", channel).json()
    mine, theirs = upload(hub, "a_own", channel), upload(hub, "a_bob", channel)
    put(hub, "a_own", task, mine)
    put(hub, "a_bob", task, theirs)

    def remove(who: str, file: str) -> Any:
        return hub.send(who, "DELETE", f"/v1/tasks/{task['id']}/files/{file}")

    assert code(remove("a_bob", mine)) == "forbidden"
    assert names(remove("a_bob", theirs).json()) == [(mine, "person")]
    assert hub.send("a_bob", "GET", f"/v1/attachments/{theirs}").status_code == 404
    assert remove("a_own", theirs).status_code == 404
    act(hub, "a_own", task, "done")
    assert code(remove("a_own", mine)) == "bad_state"
    assert code(put(hub, "a_own", task, upload(hub, "a_own", channel))) == "bad_state"
    assert hub.send("a_bob", "GET", f"/v1/attachments/{mine}").status_code == 200


def test_an_admin_says_which_events_suggest_tasks() -> None:
    hub, org, channel = org_with_two()
    path = f"/v1/channels/{channel}/watches"
    asked = {"repo": WEB, "checks": True}
    # Only a repository the channel's tasks are about.
    assert code(hub.send("a_own", "PUT", path, asked)) == "unknown_repo"
    with_repo(hub, org, channel)
    assert code(hub.send("a_bob", "PUT", path, asked)) == "forbidden"
    assert hub.send("a_own", "PUT", path, {"repo": WEB}).status_code == 422
    saved = hub.send("a_own", "PUT", path, asked).json()
    more = {"repo": WEB, "issues": True, "label": "bug"}
    again = hub.send("a_own", "PUT", path, more).json()
    assert (again["watch"]["id"], again["hook"]) == (saved["watch"]["id"], saved["hook"])
    [watch] = hub.send("a_bob", "GET", path).json()["items"]
    assert (watch["checks"], watch["label"], watch["heard_at"]) == (False, "bug", None)
    assert saved["hook"]["secret"] not in hub.send("a_own", "GET", path).text

    # With the repository goes what was watched in it.
    changed = hub.send("a_own", "PATCH", f"/v1/orgs/{org}/channels/{channel}", {"repos": []})
    assert changed.status_code == 200
    assert hub.send("a_bob", "GET", path).json()["items"] == []


def test_a_suggested_task_is_nobodys_until_somebody_says_yes() -> None:
    hub, org, channel = org_with_two()
    with_repo(hub, org, channel)
    path = f"/v1/channels/{channel}/watches"
    watch = hub.send("a_own", "PUT", path, {"repo": WEB, "checks": True}).json()["watch"]
    url = "https://github.com/acme/shop-web/actions/runs/1"
    happened = TaskTrigger(kind="check", url=url, label="Tests")
    tasks = cast("FakeHub", cast("Starlette", hub.client.app).state.hub).tasks
    first = tasks.suggest(watch["id"], "Fix Tests", "Read the log.", happened)
    second = tasks.suggest(watch["id"], "Fix Lint", "Read the log.", happened)
    assert titles(hub, "a_own", channel, "list=now&mine=1") == []
    shown = page(hub, "a_bob", channel, "list=now")["items"]
    assert {task["state"] for task in shown} == {"proposed"}

    dropped = act(hub, "a_bob", {"id": first.id}, "drop").json()
    assert dropped["state"] == "dropped"
    assert inbox(hub, "a_own")["news"] == []
    task = act(hub, "a_bob", {"id": second.id}, "open").json()
    assert code(act(hub, "a_bob", task, "drop")) == "forbidden"
    assert act(hub, "a_bob", task, "take", text_version=1).json()["taken_by"] == "a_bob"


# Handing the work over (ADR 0063)


def new(hub: Hub, who: str, channel: str, title: str = "Refunds") -> Any:
    return add(hub, who, channel, title).json()


def did(hub: Hub, who: str, task: Any, verb: str, **extra: object) -> Any:
    reply = act(hub, who, task, verb, **extra)
    assert reply.status_code == 200, reply.text
    return reply.json()


def handed(hub: Hub, channel: str, title: str = "Refunds", *, to: str | None = None) -> Any:
    """Written by the owner, taken by Bob, pushed, and handed over by him."""
    task = new(hub, "a_own", channel, title)
    assert act(hub, "a_bob", task, "take", text_version=1).status_code == 200
    assert link(hub, "a_bob", task, branch="plural/t1-refunds").status_code == 200
    return did(
        hub, "a_bob", task, "hand_over", to_account=to, note="Partial refunds are left", files=2
    )


def test_work_handed_over_stays_with_who_gives_it_until_it_is_taken() -> None:
    hub, _, channel = org_with_two()
    task = handed(hub, channel, to="a_own")
    assert (task["state"], task["taken_by"]) == ("taken", "a_bob")
    said = {key: task["handoff"][key] for key in ("by", "to", "note", "files", "waits")}
    assert said == {
        "by": "a_bob",
        "to": "a_own",
        "note": "Partial refunds are left",
        "files": 2,
        "waits": True,
    }
    assert inbox(hub, "a_own")["offered"] == ["Refunds"]
    assert page(hub, "a_own", channel)["counts"]["waiting_for_me"] == 1
    assert link(hub, "a_bob", task, branch="plural/t1-refunds").status_code == 200

    taken = act(hub, "a_own", task, "take", text_version=1).json()
    assert (taken["state"], taken["taken_by"], taken["last_from"]) == ("taken", "a_own", "a_bob")
    assert taken["branch"] == "plural/t1-refunds"
    assert (taken["handoff"]["note"], taken["handoff"]["waits"]) == (
        "Partial refunds are left",
        False,
    )
    assert link(hub, "a_bob", task, branch="mine").status_code == 403, "one writer"
    assert inbox(hub, "a_own")["offered"] == []
    assert inbox(hub, "a_bob")["news"] == ["Refunds"]
    # The note is about work that was given to her: whoever gets the task free starts without it.
    assert did(hub, "a_own", task, "give_back")["handoff"] is None


def test_who_cannot_take_the_work_leaves_it_where_it_was() -> None:
    hub, _, channel = org_with_two()
    task = handed(hub, channel, to="a_own")
    left = did(hub, "a_own", task, "decline")
    assert (left["state"], left["taken_by"], left["handoff"]) == ("taken", "a_bob", None)
    assert inbox(hub, "a_bob")["news"] == ["Refunds"]
    assert code(act(hub, "a_own", task, "take", text_version=1)) == "already_taken"

    did(hub, "a_bob", task, "hand_over", to_account="a_own")
    assert did(hub, "a_bob", task, "keep")["handoff"] is None
    assert code(act(hub, "a_own", task, "take", text_version=1)) == "already_taken"
    assert code(act(hub, "a_bob", task, "keep")) == "bad_state"


def test_work_handed_to_whoever_wants_it_goes_to_the_first() -> None:
    hub, org, channel = org_with_two()
    hub.add("a_own", org, "a_cat")
    task = handed(hub, channel)
    assert task["handoff"]["to"] is None
    assert inbox(hub, "a_own")["offered"] == []
    assert act(hub, "a_own", task, "decline").status_code == 403
    assert code(act(hub, "a_bob", task, "take", text_version=1)) == "already_taken"
    replies = [
        act(hub, "a_own", task, "take", text_version=1),
        act(hub, "a_cat", task, "take", text_version=1),
    ]
    assert sorted(reply.status_code for reply in replies) == [200, 409]


def test_work_is_handed_to_a_named_colleague_only() -> None:
    hub, org, channel = org_with_two()
    hub.add("a_own", org, "a_cat")
    task = handed(hub, channel, to="a_own")
    assert code(act(hub, "a_cat", task, "take", text_version=1)) == "already_taken"
    assert act(hub, "a_cat", task, "decline").status_code == 403
    assert act(hub, "a_own", task, "hand_over", to_account=None).status_code == 403
    assert code(act(hub, "a_bob", task, "hand_over", to_account="a_bob")) == "own_work"
    assert act(hub, "a_bob", task, "hand_over", to_account="acc_no").status_code == 404
    assert act(hub, "a_bob", task, "hand_over").status_code == 422, "says to whom"
    assert act(hub, "a_bob", task, "keep", note="x").status_code == 422
    edit(hub, "a_own", task, 1, text="Another text")
    assert code(act(hub, "a_own", task, "take", text_version=1)) == "text_changed"


def test_work_in_review_changes_hands_with_its_pull_request() -> None:
    hub, _, channel = org_with_two()
    task = in_review(hub, channel)
    pull = "https://github.com/acme/shop-web/pull/415"
    link(hub, "a_bob", task, pull_request=pull)
    did(hub, "a_bob", task, "ask_review", to_account="a_own")
    did(hub, "a_bob", task, "hand_over", to_account="a_own")
    taken = act(hub, "a_own", task, "take", text_version=1).json()
    assert (taken["state"], taken["pull_request"]) == ("review", pull)
    assert taken["reviewer"] is None, "nobody looks at their own work"


def test_an_admin_takes_the_task_of_somebody_who_is_away() -> None:
    hub, _, channel = org_with_two()
    task = new(hub, "a_bob", channel)
    act(hub, "a_bob", task, "take", text_version=1)
    link(hub, "a_bob", task, branch="plural/t1-refunds")
    assert act(hub, "a_own", task, "take_over").status_code == 422, "says what was read"
    taken = did(hub, "a_own", task, "take_over", text_version=1)
    assert (taken["taken_by"], taken["last_from"]) == ("a_own", "a_bob")
    assert taken["branch"] == "plural/t1-refunds"
    assert inbox(hub, "a_bob")["news"] == ["Refunds"]
    assert code(act(hub, "a_own", task, "take_over", text_version=1)) == "already_taken"
    assert act(hub, "a_bob", task, "take_over", text_version=1).status_code == 403


def test_a_taking_no_session_came_of_is_taken_back() -> None:
    hub, _, channel = org_with_two()
    task = handed(hub, channel, to="a_own")
    act(hub, "a_own", task, "take", text_version=1)
    assert act(hub, "a_bob", task, "untake").status_code == 403
    back = did(hub, "a_own", task, "untake")
    assert (back["taken_by"], back["handoff"]["waits"]) == ("a_bob", True)
    assert inbox(hub, "a_own")["offered"] == ["Refunds"]

    did(hub, "a_own", task, "take_over", text_version=1)
    back = did(hub, "a_own", task, "untake")
    assert (back["taken_by"], back["handoff"]) == ("a_bob", None)
    assert act(hub, "a_bob", task, "untake").status_code == 409

    free = new(hub, "a_own", channel, "Export")
    act(hub, "a_own", free, "take", text_version=1)
    assert did(hub, "a_own", free, "untake")["state"] == "open"


def test_who_leaves_is_handed_nothing() -> None:
    hub, org, channel = org_with_two()
    task = new(hub, "a_own", channel)
    act(hub, "a_own", task, "take", text_version=1)
    did(hub, "a_own", task, "hand_over", to_account="a_bob")
    assert (hub.remove("a_bob", org, "a_bob")).status_code == 204
    left = read(hub, "a_own", task)
    assert (left["taken_by"], left["handoff"]) == ("a_own", None)
