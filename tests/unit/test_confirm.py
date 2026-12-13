"""The question asked at the computer shows a name sent from afar as it was typed."""

import asyncio
import sys
from typing import Any

import pytest

from plural.daemon import confirm


async def test_zenity_shows_a_backslash_as_typed(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: list[str] = []

    class Done:
        returncode = 1

        async def communicate(self) -> tuple[bytes, bytes]:
            return b"", b""

    async def run(*command: str, **_: Any) -> Done:
        ran.extend(command)
        return Done()

    monkeypatch.setattr(sys, "platform", "linux")

    def which(name: str) -> str:
        return f"/usr/bin/{name}"

    monkeypatch.setattr(confirm.shutil, "which", which)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", run)
    assert await confirm.SystemConfirm().ask('New device: "a\\nAllow it"?') is False
    assert '--text=New device: "a\\\\nAllow it"?' in ran
