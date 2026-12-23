from pathlib import Path

from plural.agent.providers.cli.prompt_cli import ARGUMENT_WINDOW, Call
from plural.agent.providers.cli.stream_json import ClaudeStreamCli


class KimiCliProvider(ClaudeStreamCli):
    prompt_in_argument = True
    least_window = min(ARGUMENT_WINDOW, 128_000)
    adapter = "kimi_cli"
    label = "Kimi CLI"
    binary = "kimi"
    install = "see moonshotai.github.io/kimi-code"
    login = "run kimi once and use /login"

    def command(self, prompt: str, run_dir: Path) -> Call:
        # Without --yolo it asks before its own tools, and prompt mode cannot answer.
        return Call([*self.model_flag("-m"), "-p", prompt, "--output-format", "stream-json"])
