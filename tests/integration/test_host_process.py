import json
import subprocess
import sys
from pathlib import Path

from tests.system_env import BARE_ENV


def test_machine_mode_host_quits_when_its_parent_closes_stdin(tmp_path: Path) -> None:
    command = [
        str(Path(sys.executable).parent / "plural"),
        "host",
        "--json",
        "--local",
        "--workspace",
        str(tmp_path),
        "--port",
        "0",
    ]
    environment = {"PLURAL_DATA_DIR": str(tmp_path / "data"), **BARE_ENV}
    child = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=environment,
        text=True,
    )
    assert child.stdout is not None
    assert child.stdin is not None
    try:
        ready = json.loads(child.stdout.readline())
        assert ready["type"] == "ready"
        child.stdin.close()
        assert child.wait(timeout=20) == 0
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=10)


def test_a_host_that_cannot_start_says_why_where_its_parent_reads_it(tmp_path: Path) -> None:
    gone = tmp_path / ("a long name " * 8).strip() / "[bold]kept[/bold]"
    command = [str(Path(sys.executable).parent / "plural"), "host", "--json", "--local"]
    done = subprocess.run(
        [*command, "--workspace", str(gone)],
        env={"PLURAL_DATA_DIR": str(tmp_path / "data"), **BARE_ENV},
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    assert (done.returncode, done.stdout) == (1, "")
    assert f"the workspace {gone} does not exist" in done.stderr


def test_a_failure_nobody_foresaw_is_one_line_for_the_app_and_whole_in_the_log(
    tmp_path: Path,
) -> None:
    data = tmp_path / "data"
    data.mkdir()
    # The folder of the sessions cannot be made.
    (data / "sessions").write_text("")
    command = [str(Path(sys.executable).parent / "plural"), "host", "--json", "--local"]
    done = subprocess.run(
        [*command, "--workspace", str(tmp_path)],
        env={"PLURAL_DATA_DIR": str(data), "FORCE_COLOR": "1", **BARE_ENV},
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    assert (done.returncode, done.stdout) == (1, "")
    assert len(done.stderr.splitlines()) == 1
    assert "sessions" in done.stderr
    assert "Traceback" in (data / "logs" / "host.log").read_text(encoding="utf-8")
