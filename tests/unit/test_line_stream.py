import threading
from pathlib import Path

import pytest
from tests.system_env import BARE_ENV, unix_only

from plural.agent.sandbox import local
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.core import bash
from plural.agent.tools.streaming import MAX_BATCH_LINES, MAX_STREAMED_CHARS, LineStream


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _env(home: Path) -> dict[str, str]:
    # HOME points at an empty directory so nothing of the developer's reaches the output under test.
    return {**BARE_ENV, "HOME": str(home)}


def test_complete_lines_are_batched_and_partial_ones_wait() -> None:
    clock = Clock()
    sent: list[str] = []
    stream = LineStream(sent.append, clock=clock)

    stream.feed("one\ntw")
    assert sent == []
    clock.now = 0.2
    stream.feed("o\nthr")
    assert sent == ["one\ntwo\n"]
    clock.now = 0.5
    stream.feed("ee\n")
    assert sent == ["one\ntwo\n", "three\n"]
    stream.feed("tail")
    stream.flush()
    assert sent == ["one\ntwo\n", "three\n"]


def test_a_burst_of_lines_is_sent_in_one_event() -> None:
    sent: list[str] = []
    stream = LineStream(sent.append, clock=Clock())
    stream.feed("x\n" * MAX_BATCH_LINES)
    assert len(sent) == 1
    assert sent[0].count("\n") == MAX_BATCH_LINES


def test_streaming_stops_after_the_cap_but_flush_is_safe() -> None:
    sent: list[str] = []
    stream = LineStream(sent.append, clock=Clock())
    line = "y" * 99 + "\n"
    for _ in range(MAX_STREAMED_CHARS // 100 + 50):
        stream.feed(line)
    stream.flush()
    assert sum(len(chunk) for chunk in sent) == MAX_STREAMED_CHARS


def test_a_line_without_a_newline_is_bounded() -> None:
    sent: list[str] = []
    stream = LineStream(sent.append, clock=Clock())
    stream.feed("x" * (MAX_STREAMED_CHARS * 2))
    stream.feed("\n")
    stream.flush()
    assert "".join(sent) == "x" * MAX_STREAMED_CHARS


async def test_the_local_backend_streams_chunks_and_returns_everything(tmp_path: Path) -> None:
    chunks: list[str] = []
    result = await LocalBackend().run(
        "printf 'héllo\\n'; sleep 0.1; printf 'wörld\\n'",
        cwd=tmp_path,
        env=_env(tmp_path),
        timeout=10,
        on_output=chunks.append,
    )
    assert result.exit_code == 0
    assert result.output == "héllo\nwörld\n"
    assert "".join(chunks) == result.output
    assert len(chunks) >= 2


async def test_a_multibyte_character_split_across_reads_is_kept_whole(tmp_path: Path) -> None:
    chunks: list[str] = []
    command = "printf '\\xe2\\x82'; sleep 0.1; printf '\\xac\\n'"
    result = await LocalBackend().run(
        command, cwd=tmp_path, env=_env(tmp_path), timeout=10, on_output=chunks.append
    )
    assert result.output == "€\n"
    assert "".join(chunks) == "€\n"


async def test_a_timeout_still_reports_a_timeout(tmp_path: Path) -> None:
    result = await LocalBackend().run(
        "printf 'start\\n'; sleep 5",
        cwd=tmp_path,
        env=_env(tmp_path),
        timeout=0.3,
    )
    assert result.timed_out


async def test_the_local_backend_keeps_only_a_bounded_output_tail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local, "MAX_CAPTURE_BYTES", 8)
    result = await LocalBackend().run(
        "printf '0123456789ab'",
        cwd=tmp_path,
        env=_env(tmp_path),
        timeout=10,
    )
    assert result.output == "456789ab"
    assert result.omitted_bytes == 4


async def test_bash_reads_no_profile_or_rc_file(tmp_path: Path) -> None:
    for name in (".bash_profile", ".bash_login", ".profile", ".bashrc"):
        (tmp_path / name).write_text("export LEAKED=from-profile\n")
    env = {**BARE_ENV, "HOME": str(tmp_path)}
    result = await LocalBackend().run('echo "[$LEAKED]"', cwd=tmp_path, env=env, timeout=10)
    assert result.output.strip() == "[]"


@unix_only
def test_the_login_shell_path_is_read_once_and_given_to_bash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell = tmp_path / "fake-shell"
    shell.write_text(
        '#!/bin/sh\necho "welcome from the profile"\nPATH=/login/bin:/usr/bin\neval "$2"\n'
    )
    shell.chmod(0o755)
    found = bash.login_path(str(shell))
    assert found == "/login/bin:/usr/bin"
    monkeypatch.setattr(bash, "_login_path", None)
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    assert bash.sandbox_env()["PATH"] == "/usr/bin:/bin"
    bash.use_login_path(found)
    assert bash.sandbox_env()["PATH"] == "/login/bin:/usr/bin"


def test_a_slow_or_broken_login_shell_leaves_the_hosts_path(tmp_path: Path) -> None:
    slow = tmp_path / "slow-shell"
    slow.write_text("#!/bin/sh\nsleep 5\n")
    slow.chmod(0o755)
    assert bash.login_path(str(slow), timeout=0.2) is None
    assert bash.login_path(str(tmp_path / "missing")) is None


async def test_a_slow_profile_holds_up_the_first_command_not_the_hosts_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    profile_done = threading.Event()

    def slow_login_path() -> str:
        profile_done.wait(5)
        return "/login/bin"

    monkeypatch.setattr(bash, "login_path", slow_login_path)
    monkeypatch.setattr(bash, "_login_path", None)
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    bash.read_login_path()
    assert bash.sandbox_env()["PATH"] == "/usr/bin:/bin"
    profile_done.set()
    await bash.settle_login_path()
    assert bash.sandbox_env()["PATH"] == "/login/bin"
