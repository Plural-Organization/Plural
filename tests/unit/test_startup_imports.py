import subprocess
import sys

HEAVY = ("mcp",)


def test_the_host_modules_do_not_load_the_mcp_sdk_until_a_server_starts() -> None:
    code = (
        "import sys\n"
        "import plural.cli.main, plural.host.bootstrap, plural.agent.mcp\n"
        f"print([name for name in {HEAVY!r} if name in sys.modules])"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60
    )
    assert result.stdout.strip() == "[]"


def test_the_cli_does_not_load_a_subcommand_until_it_runs() -> None:
    code = (
        "import sys\n"
        "import plural.cli.main\n"
        "lazy = ('plural.cli.account', 'plural.cli.agent', 'plural.cli.team',\n"
        "        'plural.cli.remote', 'plural.cli.bridge', 'plural.cli.stop',\n"
        "        'plural.host.team', 'plural.storage.sqlite_store')\n"
        "print([name for name in lazy if name in sys.modules])"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60
    )
    assert result.stdout.strip() == "[]"


def test_help_lists_every_lazy_command_without_loading_them() -> None:
    code = (
        "import sys\n"
        "from typer.testing import CliRunner\n"
        "from plural.cli.main import app\n"
        "out = CliRunner().invoke(app, ['--help']).output\n"
        "print(all(n in out for n in ('login', 'logout', 'whoami', 'stop', 'team', 'agent',\n"
        "          'remote', 'bridge', 'host')), 'plural.cli.account' in sys.modules)"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60
    )
    assert result.stdout.strip() == "True False"
