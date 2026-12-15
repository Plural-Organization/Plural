import hashlib
import http.server
import io
import os
import platform
import signal
import subprocess
import sys
import tarfile
import threading
import time
from collections.abc import Callable, Generator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from tests.system_env import unix_only

# install.sh is a shell script for macOS and Linux.
pytestmark = unix_only

INSTALLER = Path(__file__).resolve().parents[2] / "install.sh"
VERSION = "9.9.9"
SLOW_SIZE = 200 * 1024 * 1024

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the installer is a POSIX script")


def _os_arch() -> tuple[str, str]:
    system = "darwin" if platform.system() == "Darwin" else "linux"
    arch = "arm64" if platform.machine().lower() in {"arm64", "aarch64"} else "x64"
    return system, arch


def _archive(files: dict[str, tuple[bytes, int]]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, (content, mode) in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.mode = mode
            archive.addfile(info, io.BytesIO(content))
    return buffer.getvalue()


def release_assets() -> dict[str, bytes]:
    """A release as the installer expects it: gzip archives with their checksums."""
    system, arch = _os_arch()
    script = f"#!/bin/sh\necho {VERSION}\n".encode()
    archives = {f"plural-{system}-{arch}.tar.gz": _archive({"plural/plural": (script, 0o755)})}
    assets = dict(archives)
    for name, data in archives.items():
        assets[f"{name}.sha256"] = f"{hashlib.sha256(data).hexdigest()}  {name}\n".encode()
    return assets


@contextmanager
def release_server(slow: bool) -> Generator[int]:
    """Serves the release. With slow, the archives never finish, so a run stays in its download."""
    assets = release_assets()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return None

        def _asset(self) -> tuple[str, bytes] | None:
            name = self.path.rsplit("/", 1)[-1]
            data = assets.get(name)
            if data is None:
                self.send_error(404)
                return None
            return name, data

        def do_HEAD(self) -> None:
            found = self._asset()
            if found is None:
                return
            name, data = found
            self.send_response(200)
            self.send_header(
                "Content-Length", str(SLOW_SIZE if slow and name.endswith(".gz") else len(data))
            )
            self.end_headers()

        def do_GET(self) -> None:
            found = self._asset()
            if found is None:
                return
            name, data = found
            if not (slow and name.endswith(".gz")):
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(SLOW_SIZE))
            self.end_headers()
            try:
                while True:
                    self.wfile.write(b"x" * 4096)
                    self.wfile.flush()
                    time.sleep(0.05)
            except (BrokenPipeError, ConnectionResetError):
                return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield int(server.server_address[1])
    finally:
        server.shutdown()
        server.server_close()


def environment(home: Path, port: int) -> dict[str, str]:
    bin_dir = home / "bin"
    return {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "HOME": str(home),
        "PLURAL_VERSION": VERSION,
        "PLURAL_RELEASE_URL": f"http://127.0.0.1:{port}/releases",
        "PLURAL_INSTALL_DIR": str(bin_dir),
    }


def start(home: Path, port: int) -> subprocess.Popen[str]:
    return subprocess.Popen(
        ["sh", str(INSTALLER)],
        env=environment(home, port),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )


def curls_of(port: int, downloads_only: bool = False) -> list[str]:
    """The curl processes talking to this server.

    The installer also runs short curls for the size and the checksum of each archive. With
    downloads_only, only the long archive downloads count (they carry a stall limit), so a test
    does not mistake a probe for a download.
    """
    listing = subprocess.run(
        ["ps", "-axo", "pid=,command="], capture_output=True, text=True, check=True
    ).stdout
    return [
        line
        for line in listing.splitlines()
        if f"127.0.0.1:{port}" in line
        and "curl" in line
        and (not downloads_only or "--speed-limit" in line)
    ]


def wait_for(condition: Callable[[], bool], what: str, seconds: float = 60) -> None:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.1)
    raise AssertionError(f"timed out waiting for {what}")


def ctrl_c(process: subprocess.Popen[str]) -> None:
    """What the terminal does: the signal goes to the whole foreground process group."""
    os.killpg(process.pid, signal.SIGINT)


def lock_of(home: Path) -> Path:
    return home / ".cache" / "plural" / "install.lock"


def test_a_release_installs(tmp_path: Path) -> None:
    with release_server(slow=False) as port:
        done = subprocess.run(
            ["sh", str(INSTALLER)],
            env=environment(tmp_path, port),
            capture_output=True,
            text=True,
            timeout=60,
        )
    assert done.returncode == 0, done.stderr
    assert f"plural {VERSION} is installed" in done.stdout
    assert (tmp_path / "bin" / "plural").exists()
    assert not (tmp_path / "bin" / "plural-host").exists()
    assert not lock_of(tmp_path).exists()


def test_interrupting_leaves_no_download_running(tmp_path: Path) -> None:
    with release_server(slow=True) as port:
        process = start(tmp_path, port)
        wait_for(lambda: len(curls_of(port, downloads_only=True)) >= 1, "the download to start")
        ctrl_c(process)
        process.communicate(timeout=60)
        assert process.returncode == 130
        # A background curl ignores the terminal's Ctrl+C, so the installer has to stop it itself.
        wait_for(lambda: curls_of(port) == [], "the downloads to stop")
    assert not lock_of(tmp_path).exists()


def test_a_second_install_is_refused_while_one_runs(tmp_path: Path) -> None:
    with release_server(slow=True) as port:
        first = start(tmp_path, port)
        try:
            wait_for(
                lambda: (
                    lock_of(tmp_path).exists() and len(curls_of(port, downloads_only=True)) >= 1
                ),
                "the first run",
            )
            second = subprocess.run(
                ["sh", str(INSTALLER)],
                env=environment(tmp_path, port),
                capture_output=True,
                text=True,
                timeout=60,
            )
            assert second.returncode == 1
            assert "another plural install is running" in second.stderr
            assert first.poll() is None
        finally:
            ctrl_c(first)
            first.communicate(timeout=60)
        wait_for(lambda: curls_of(port) == [], "the downloads to stop")


def test_a_lock_left_by_a_dead_run_is_taken_over(tmp_path: Path) -> None:
    gone = subprocess.Popen(["true"])
    gone.wait()
    lock = lock_of(tmp_path)
    lock.mkdir(parents=True)
    (lock / "pid").write_text(f"{gone.pid}\n")
    with release_server(slow=False) as port:
        done = subprocess.run(
            ["sh", str(INSTALLER)],
            env=environment(tmp_path, port),
            capture_output=True,
            text=True,
            timeout=60,
        )
    assert done.returncode == 0, done.stderr
    assert not lock.exists()


# The system's programs only: a Plural installed on the machine running the tests is no "copy".
SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"


def run_installer(home: Path, port: int, **extra: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["sh", str(INSTALLER)],
        env={**environment(home, port), "PATH": f"{home / 'bin'}:{SYSTEM_PATH}", **extra},
        capture_output=True,
        text=True,
        timeout=60,
    )


def other_copy(folder: Path, name: str) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text("#!/bin/sh\necho old\n")
    path.chmod(0o755)
    return path


def test_the_host_is_started_once_before_the_installer_ends(tmp_path: Path) -> None:
    with release_server(slow=False) as port:
        done = run_installer(tmp_path, port)
    assert done.returncode == 0, done.stderr
    # The slow first start is paid here, where an install is waited for, not in `plural login`.
    assert "Starting plural once" in done.stdout


def test_an_older_copy_that_comes_first_is_called_out_and_left_alone(tmp_path: Path) -> None:
    old = other_copy(tmp_path / "usr-local", "plural")
    with release_server(slow=False) as port:
        environment_path = f"{tmp_path / 'usr-local'}:{tmp_path / 'bin'}:{SYSTEM_PATH}"
        done = run_installer(tmp_path, port, PATH=environment_path)
    assert done.returncode == 0, done.stderr
    assert f"plural resolves to {old.resolve()}" in done.stdout
    assert "not the one just installed" in done.stdout
    assert old.exists()


def test_a_copy_that_comes_later_is_only_mentioned(tmp_path: Path) -> None:
    old = other_copy(tmp_path / "elsewhere", "plural")
    with release_server(slow=False) as port:
        environment_path = f"{tmp_path / 'bin'}:{tmp_path / 'elsewhere'}:{SYSTEM_PATH}"
        done = run_installer(tmp_path, port, PATH=environment_path)
    assert done.returncode == 0, done.stderr
    assert "other copies of plural are on your PATH" in done.stdout
    assert str(old.resolve()) in done.stdout
    assert "warning" not in done.stdout


def test_a_single_install_says_nothing_about_copies(tmp_path: Path) -> None:
    with release_server(slow=False) as port:
        done = run_installer(tmp_path, port)
    assert "other copies" not in done.stdout
    assert "resolves to" not in done.stdout


def test_an_install_of_0_4_9_is_replaced_by_one_plural(tmp_path: Path) -> None:
    """Up to 0.4.9: a Bun client `plural` in bin, and the engine `plural-host` linked from data."""
    bin_dir, data = tmp_path / "bin", tmp_path / ".local" / "share" / "plural"
    other_copy(bin_dir, "plural")
    engine = other_copy(data / "plural-host", "plural-host")
    (bin_dir / "plural-host").symlink_to(engine)
    with release_server(slow=False) as port:
        done = run_installer(tmp_path, port)
    assert done.returncode == 0, done.stderr
    assert (bin_dir / "plural").resolve() == (data / "plural" / "plural").resolve()
    assert not (bin_dir / "plural-host").is_symlink()
    assert not (data / "plural-host").exists()
    assert "warning" not in done.stdout


def test_a_plural_host_elsewhere_on_the_path_is_named_and_left_alone(tmp_path: Path) -> None:
    old = other_copy(tmp_path / "elsewhere", "plural-host")
    with release_server(slow=False) as port:
        environment_path = f"{tmp_path / 'bin'}:{tmp_path / 'elsewhere'}:{SYSTEM_PATH}"
        done = run_installer(tmp_path, port, PATH=environment_path)
    assert done.returncode == 0, done.stderr
    assert f"{old} is the engine of Plural 0.4.9 or older" in done.stdout
    assert old.exists()


def test_old_unfinished_downloads_are_cleared_and_recent_ones_kept(tmp_path: Path) -> None:
    cache = tmp_path / ".cache" / "plural"
    old, recent = cache / ("a" * 64), cache / ("b" * 64)
    for folder in (old, recent):
        folder.mkdir(parents=True)
        (folder / "plural-x.tar.gz").write_bytes(b"half")
    week_ago = time.time() - 8 * 86400
    os.utime(old, (week_ago, week_ago))
    with release_server(slow=False) as port:
        done = run_installer(tmp_path, port, XDG_CACHE_HOME=str(tmp_path / ".cache"))
    assert done.returncode == 0, done.stderr
    assert not old.exists()
    assert recent.exists()


def test_an_old_uv_install_of_the_host_is_removed_when_the_frozen_host_takes_over(
    tmp_path: Path,
) -> None:
    tools = tmp_path / "fake-uv"
    tools.mkdir()
    marker = tmp_path / "uv-calls"
    uv = tools / "uv"
    uv.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> "{marker}"\n'
        'if [ "$1 $2" = "tool list" ]; then echo "plural-agent v0.2.1"; fi\n'
    )
    uv.chmod(0o755)
    with release_server(slow=False) as port:
        done = run_installer(tmp_path, port, PATH=f"{tools}:{tmp_path / 'bin'}:{SYSTEM_PATH}")
    assert done.returncode == 0, done.stderr
    calls = marker.read_text()
    assert "tool uninstall plural-agent" in calls
    assert "Removing the old uv install" in done.stdout
    # The frozen host is what stays on the path.
    assert (tmp_path / "bin" / "plural").exists()


def test_without_an_old_uv_install_uv_is_left_alone(tmp_path: Path) -> None:
    tools = tmp_path / "fake-uv"
    tools.mkdir()
    marker = tmp_path / "uv-calls"
    uv = tools / "uv"
    uv.write_text(f'#!/bin/sh\necho "$@" >> "{marker}"\n')
    uv.chmod(0o755)
    with release_server(slow=False) as port:
        done = run_installer(tmp_path, port, PATH=f"{tools}:{tmp_path / 'bin'}:{SYSTEM_PATH}")
    assert done.returncode == 0, done.stderr
    assert "uninstall" not in (marker.read_text() if marker.exists() else "")


def _app_release(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, checksum: str | None = None
) -> str:
    """A release that also carries the desktop app's disk image, with a marker inside it."""
    image = tmp_path / "image"
    (image / "Plural.app" / "Contents").mkdir(parents=True)
    (image / "Plural.app" / "Contents" / "marker").write_text("v1")
    dmg = tmp_path / "built.dmg"
    subprocess.run(
        ["hdiutil", "create", "-quiet", "-srcfolder", str(image), "-volname", "Plural", str(dmg)],
        check=True,
    )
    data = dmg.read_bytes()
    name = f"Plural-Code-{_os_arch()[1]}.dmg"
    digest = checksum or hashlib.sha256(data).hexdigest()
    assets = {**release_assets(), name: data, f"{name}.sha256": f"{digest}  {name}\n".encode()}
    monkeypatch.setattr(sys.modules[__name__], "release_assets", lambda: assets)
    return name


def _install_app(tmp_path: Path) -> tuple[subprocess.CompletedProcess[str], Path]:
    home = tmp_path / "home"
    home.mkdir()
    folder = tmp_path / "apps"
    with release_server(False) as port:
        env = {**environment(home, port), "PLURAL_APP_DIR": str(folder)}
        done = subprocess.run(
            ["sh", str(INSTALLER), "--app"], env=env, capture_output=True, text=True, timeout=120
        )
    return done, folder


@pytest.mark.skipif(platform.system() != "Darwin", reason="the app is for macOS")
def test_app_install_puts_the_app_in_the_folder(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _app_release(monkeypatch, tmp_path)
    done, folder = _install_app(tmp_path)
    assert done.returncode == 0, done.stderr
    assert (folder / "Plural.app" / "Contents" / "marker").read_text() == "v1"
    assert not (folder / "Plural.app.new").exists()


@pytest.mark.skipif(platform.system() != "Darwin", reason="the app is for macOS")
def test_app_install_with_a_wrong_checksum_installs_nothing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _app_release(monkeypatch, tmp_path, checksum="0" * 64)
    done, folder = _install_app(tmp_path)
    assert done.returncode != 0
    assert "checksum mismatch" in done.stderr
    assert not (folder / "Plural.app").exists()
