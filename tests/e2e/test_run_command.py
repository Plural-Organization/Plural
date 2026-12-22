"""`plural run`: a task with nobody to ask."""

import json
import sys
from pathlib import Path

import pytest

from plural.cli.run import Allow, Outcome, carry_out
from plural.host.config import HostSettings
from plural.protocol.models import RunEndReason
from tests.doubles import FakeProvider, reply, use_tool
from tests.e2e.support import free_port


async def carried(tmp_path: Path, allow: Allow) -> Outcome:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    provider = FakeProvider([use_tool("write", "c1", path="a.txt", content="x\n"), reply("Done.")])
    settings = HostSettings(
        workspace=workspace, data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    return await carry_out(settings, "write it", allow, provider=provider)


async def test_what_is_not_allowed_is_refused_and_named(tmp_path: Path) -> None:
    outcome = await carried(tmp_path, Allow.NOTHING)
    assert (outcome.text, outcome.code, outcome.refused) == ("Done.", 0, ["write a.txt"])
    assert not (tmp_path / "ws" / "a.txt").exists()


async def test_edits_are_made_when_allowed(tmp_path: Path) -> None:
    outcome = await carried(tmp_path, Allow.EDITS)
    assert outcome.refused == []
    assert (tmp_path / "ws" / "a.txt").read_text() == "x\n"
    assert json.loads(outcome.as_json())["result"] == "Done."


@pytest.mark.skipif(sys.platform != "darwin", reason="the sandbox is macOS's own")
async def test_commands_run_in_the_sandbox_and_ask_to_leave_it(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    provider = FakeProvider(
        [
            use_tool("bash", "c1", command="echo in > a.txt; echo out > ../b.txt"),
            use_tool("bash", "c2", command="echo out > ../b.txt", outside_sandbox=True),
            reply("Done."),
        ]
    )
    settings = HostSettings(
        workspace=workspace, data_dir=tmp_path / "data", port=free_port(), provider="fake"
    )
    outcome = await carry_out(settings, "go", Allow.SANDBOX, provider=provider)
    assert outcome.refused == ["bash echo out > ../b.txt"]
    assert (workspace / "a.txt").read_text() == "in\n"
    assert not (tmp_path / "b.txt").exists()
    told = str(provider.requests[1].messages[-1])
    assert "Operation not permitted" in told
    assert "outside_sandbox: true" in told


def test_a_run_that_failed_says_so() -> None:
    assert Outcome(reason=RunEndReason.LIMIT).code == 1
