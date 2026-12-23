"""What a checker finds too late for one edit is told with the next one."""

import asyncio
from collections.abc import Mapping
from pathlib import Path

import pytest

from plural.agent import diagnostics
from plural.agent.diagnostics import Diagnostics, Problem


class Unboxed:
    def wrap(
        self, argv: tuple[str, ...], env: Mapping[str, str]
    ) -> tuple[tuple[str, ...], dict[str, str]]:
        return argv, dict(env)


class SlowOnce:
    """Calls each line that says BAD a problem; the first answer after an edit is late."""

    label = "checker"

    def __init__(self) -> None:
        self.checks = 0

    async def start(self) -> None: ...

    async def stop(self) -> None: ...

    async def check(self, path: Path, text: str) -> list[Problem]:
        self.checks += 1
        if self.checks == 2:
            await asyncio.sleep(0.2)
        lines = enumerate(text.splitlines(), 1)
        return [Problem(number, 1, line) for number, line in lines if "BAD" in line]


async def test_a_late_answer_is_not_lost(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    server = SlowOnce()

    def found(*_: object) -> tuple[str, SlowOnce]:
        return "checker", server

    monkeypatch.setattr(diagnostics, "find_server", found)
    checker = Diagnostics(tmp_path, Unboxed(), wait_s=0.05)
    path = tmp_path / "a.ts"
    old = "BAD old\n"
    assert await checker.after_edit(path, old, old + "BAD one\n") == ""
    await asyncio.sleep(0.3)
    told = await checker.after_edit(path, old + "BAD one\n", old + "BAD one\nBAD two\n")
    assert "BAD one" in told
    assert "BAD two" in told
    assert "BAD old" not in told
    assert await checker.after_edit(path, "", old + "BAD one\nBAD two\n") == ""
    await checker.close()
