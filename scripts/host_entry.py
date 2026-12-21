"""Entry point of the frozen host. `--frozen-selftest` checks the bundle is complete."""

import importlib
import os
import ssl
import sys
from importlib import resources
from pathlib import Path

SELFTEST_MODULES = (
    # Code mode's sandbox: its compiled module imports `_binary` itself, out of the bundler's sight.
    "pydantic_monty",
    "pydantic_monty._binary",
    "pydantic_ai_harness.code_mode",
    "anthropic",
    "openai",
    "pydantic_ai.models.anthropic",
    "pydantic_ai.models.openai",
    "plural.host.providers",
    "plural.agent.subagents",
)


# Files the host reads at run time. --collect-submodules gathers code only, so each kind of data
# file is checked here, and the built-in agents are loaded by importing the module that reads them.
SELFTEST_DATA = (
    ("plural.agent.subagents", "builtin/explore.md"),
    ("plural.agent.subagents", "builtin/review.md"),
    ("plural.agent.skills", "builtin/plural-plugins/SKILL.md"),
    ("plural.agent.prompts", "system.md"),
    ("plural.storage.migrations", "0001_init.sql"),
)


def trust_bundled_certificates() -> None:
    import certifi

    os.environ.setdefault("SSL_CERT_FILE", certifi.where())


def use_bundled_monty() -> None:
    """The sandbox runs its code in a `monty` process: in a bundle that is the copy beside us."""
    # On Windows the copy is `monty.exe`.
    name = "monty.exe" if sys.platform == "win32" else "monty"
    bundled = os.path.join(getattr(sys, "_MEIPASS", ""), name)
    if getattr(sys, "frozen", False) and os.path.isfile(bundled):
        os.environ.setdefault("MONTY_BIN", bundled)


def code_mode_runs() -> bool:
    """Starts the sandbox and runs one line in it, as the agent's first `run_code` would."""
    import asyncio
    import tempfile

    from plural.agent.providers.code_mode import CodeMode
    from plural.agent.sandbox.base import Workspace
    from plural.agent.sandbox.local import LocalBackend
    from plural.agent.tools.base import ToolCtx
    from plural.agent.tools.registry import ToolRegistry

    async def run() -> bool:
        code_mode = CodeMode(ToolRegistry())
        await code_mode.start()
        try:
            prepared = code_mode.prepare({"code": "6 * 7"})
            with tempfile.TemporaryDirectory() as folder:
                ctx = ToolCtx(workspace=Workspace.at(Path(folder)), backend=LocalBackend())
                result = await prepared.execute(ctx)
            return not result.is_error and "42" in result.content
        finally:
            await code_mode.close()

    return asyncio.run(run())


def selftest() -> int:
    for module in SELFTEST_MODULES:
        importlib.import_module(module)
    for package, name in SELFTEST_DATA:
        if not resources.files(package).joinpath(name).is_file():
            print(f"frozen host is missing {package}/{name}", file=sys.stderr)
            return 1
    from plural.host.extras import is_installed

    if not (is_installed("anthropic") and is_installed("openai")):
        print("frozen host is missing a model SDK", file=sys.stderr)
        return 1
    if not code_mode_runs():
        print("frozen host cannot run code mode's sandbox", file=sys.stderr)
        return 1
    if ssl.create_default_context().cert_store_stats()["x509_ca"] == 0:
        print("frozen host trusts no certificate authority", file=sys.stderr)
        return 1
    print("frozen host ok")
    return 0


if __name__ == "__main__":
    trust_bundled_certificates()
    use_bundled_monty()
    if sys.argv[1:] == ["--frozen-selftest"]:
        raise SystemExit(selftest())
    from plural.cli.main import app

    app()
