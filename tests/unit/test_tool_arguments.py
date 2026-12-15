import pytest

from plural.agent.providers.api.openai_compat.adapter import (
    _PendingCall,  # pyright: ignore[reportPrivateUsage]
)
from plural.agent.providers.arguments import read_arguments
from plural.agent.providers.cli.answer import parse_answer, tool_call


@pytest.mark.parametrize(
    ("written", "meant"),
    [
        ('{"path": "a.py",}', {"path": "a.py"}),
        ('{"paths": ["a.py", "b.py", ], }', {"paths": ["a.py", "b.py"]}),
        (
            '{"all": True, "limit": None, "deep": False}',
            {"all": True, "limit": None, "deep": False},
        ),
        ('```json\n{"path": "a.py"}\n```', {"path": "a.py"}),
        ('```{"path": "a.py"}```', {"path": "a.py"}),
        ('{"command": "echo one\necho two"}', {"command": "echo one\necho two"}),
    ],
)
def test_a_slip_of_form_is_mended(written: str, meant: object) -> None:
    assert read_arguments(written) == meant


def test_what_a_string_says_is_never_touched() -> None:
    written = '{"text": "True, None,} and ``` stay", "ok": True,}'

    assert read_arguments(written) == {"text": "True, None,} and ``` stay", "ok": True}


@pytest.mark.parametrize(
    "written",
    [
        '{"content": "the file was cut sho',  # text that was cut short is not a whole value
        "{",
        '{"pattern": "x",',
        # Whole values, and still cut short: more digits, a path or more items may have followed.
        '{"command": "rm -rf build", "timeout": 12',
        '{"pattern": "KEY"',
        '{"paths": ["a", "b"',
        '{"path": "a.py", "edits": [{"old": "x", "new": "y"}',
        '{"path": a.py}',
        "{'path': 'a.py'}",
        "not json at all",
    ],
)
def test_what_cannot_be_mended_is_the_error_it_was(written: str) -> None:
    with pytest.raises(ValueError, match=r"."):
        read_arguments(written)


def test_valid_json_is_read_as_it_is() -> None:
    assert read_arguments('{"text": "a,}"}') == {"text": "a,}"}


def test_an_api_models_call_with_a_trailing_comma_runs() -> None:
    call = _PendingCall(id="c1", name="read", arguments=['{"path": ', '"a.py",}']).request()

    assert call.parse_error is None
    assert call.args == {"path": "a.py"}


def test_an_api_models_call_cut_short_is_still_an_error() -> None:
    call = _PendingCall(id="c1", name="write", arguments=['{"content": "half a fi']).request()

    assert call.parse_error is not None


def test_a_cli_models_call_with_python_literals_runs() -> None:
    call = tool_call({"name": "grep", "args": '{"pattern": "x", "ignore_case": True}'})

    assert call.parse_error is None
    assert call.args == {"pattern": "x", "ignore_case": True}


def test_a_cli_models_answer_with_a_trailing_comma_is_read() -> None:
    answer = parse_answer('{"text": "", "tool_calls": [{"name": "ls", "args": {"path": "."}},]}')

    assert answer == ("", [("ls", {"path": "."})])
