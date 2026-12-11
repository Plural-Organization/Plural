"""Reading what a connector's own search answered (ADR 0036): any MCP server, any shape."""

import json

from plural.fake_hub.found import Found, read_found


def test_a_list_of_results_keeps_its_order_title_lines_and_link() -> None:
    answer = json.dumps(
        [
            {"title": "Rotate keys", "url": "https://jira.example/PLAT-12", "description": "Do it"},
            {"name": "Deploy  freeze", "html_url": "https://gh.example/1", "body": "No\ndeploys"},
        ]
    )
    assert read_found(answer) == [
        Found("Rotate keys", "Do it", "https://jira.example/PLAT-12"),
        Found("Deploy freeze", "No deploys", "https://gh.example/1"),
    ]


def test_a_list_inside_an_object_is_found_however_deep() -> None:
    answer = json.dumps({"data": {"issues": {"nodes": [{"title": "One"}, {"title": "Two"}]}}})
    assert [item.title for item in read_found(answer)] == ["One", "Two"]


def test_a_line_of_json_per_result_is_read_too() -> None:
    answer = '{"title": "One", "text": "first"}\n{"title": "Two", "text": "second"}'
    assert read_found(answer) == [Found("One", "first"), Found("Two", "second")]


def test_plain_text_is_one_result_cut_short() -> None:
    found = read_found("Found 3 pages about deploys.\n" + "x" * 2000)
    assert len(found) == 1
    assert found[0].title == ""
    assert found[0].snippet.startswith("Found 3 pages about deploys. x")
    assert len(found[0].snippet) == 600


def test_only_so_many_results_and_nothing_from_an_empty_answer() -> None:
    answer = json.dumps([{"title": f"T{number}"} for number in range(30)])
    assert [item.title for item in read_found(answer)] == ["T0", "T1", "T2", "T3", "T4"]
    assert read_found("  ") == []
    assert read_found("[]") == []
    assert read_found('{"results": []}') == []


def test_a_link_that_is_not_a_web_address_is_dropped() -> None:
    answer = json.dumps(
        [
            {"title": "A", "url": "javascript:alert(1)"},
            {"title": "B", "url": "file:///etc/passwd"},
            {"title": "C", "link": "https://ok.example/c"},
        ]
    )
    assert [item.link for item in read_found(answer)] == [None, None, "https://ok.example/c"]
