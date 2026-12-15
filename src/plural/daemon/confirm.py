"""A yes or no that only someone at this computer can give (ADR 0020).

Turning remote access on, sharing a folder with it and pairing a device are asked in the system's
own dialog, so a web page, even the real one gone wrong, cannot answer for the person."""

import asyncio
import shutil
import sys
from typing import Final, Protocol

ANSWER_TIMEOUT_S: Final = 120
TITLE: Final = "Plural"


class ConfirmUnavailable(Exception):
    """This computer has no way to ask."""


class Confirm(Protocol):
    async def ask(self, question: str) -> bool:
        """True only when the person said yes. A closed or unanswered dialog is a no."""
        ...


class SystemConfirm:
    def __init__(self) -> None:
        self._asking = asyncio.Lock()

    async def ask(self, question: str) -> bool:
        # The question holds names another device chose: it goes in as an argument of its own,
        # never as part of a script, and as plain text where the dialog would read markup.
        if sys.platform == "darwin":
            command = [
                "osascript",
                "-e", "on run argv",
                "-e", (
                    f'set answer to display dialog (item 1 of argv) with title "{TITLE}" '
                    'buttons {"Deny", "Allow"} default button "Deny" '
                    f"giving up after {ANSWER_TIMEOUT_S}"
                ),
                "-e", 'return button returned of answer',
                "-e", "end run",
                question,
            ]  # fmt: skip
        elif shutil.which("zenity"):
            # zenity reads escapes in its text ("\\n" a new line): a name from afar shows as typed.
            text = question.replace("\\", "\\\\")
            command = [
                "zenity", "--question", f"--title={TITLE}", f"--text={text}", "--no-markup",
                "--default-cancel", f"--timeout={ANSWER_TIMEOUT_S}",
            ]  # fmt: skip
        else:
            # kdialog cannot start on "no", so a stray Enter would say yes: not used here.
            raise ConfirmUnavailable("no dialog on this computer: use `plural remote` instead")
        if self._asking.locked():
            raise ConfirmUnavailable("another question is already open on this computer")
        async with self._asking:
            process = await asyncio.create_subprocess_exec(
                *command,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            try:
                out, _ = await asyncio.wait_for(process.communicate(), ANSWER_TIMEOUT_S + 5)
            except TimeoutError:
                process.kill()
                await process.wait()
                return False
        if process.returncode != 0:
            return False
        return sys.platform != "darwin" or out.decode().strip() == "Allow"
