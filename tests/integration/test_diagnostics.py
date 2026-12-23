"""What an edit is told by the project's own checkers. These are this repository's, for real."""

import os
import shutil
import sys
from pathlib import Path

import pytest

from plural.agent.diagnostics import Diagnostics, find_server
from plural.agent.sandbox.seatbelt import Seatbelt

REPO = Path(__file__).parents[2]
TSSERVER = REPO / "node_modules" / "typescript" / "lib" / "tsserver.js"
PYRIGHT = REPO / ".venv" / "bin" / "pyright-langserver"
# Python itself may be in the real home folder, which tests otherwise do not see.
pwd = pytest.importorskip("pwd")
HOME = Path(pwd.getpwuid(os.getuid()).pw_dir)

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="they run in macOS's sandbox")


@pytest.mark.skipif(
    not TSSERVER.is_file() or shutil.which("node") is None, reason="needs npm install"
)
async def test_typescript_names_only_what_the_edit_broke(tmp_path: Path) -> None:
    root = tmp_path
    lib = root / "node_modules" / "typescript"
    lib.parent.mkdir()
    shutil.copytree(TSSERVER.parents[1], lib)
    (root / "tsconfig.json").write_text('{"compilerOptions": {"strict": true}}')
    (root / "b.ts").write_text("export const b: number = 1;\n")
    path = root / "a.ts"
    before = 'import { b } from "./b";\nconst old: number = "was wrong";\nexport const c = b;\n'
    diagnostics = Diagnostics(root, Seatbelt(root), wait_s=30)

    async def edit(old: str, new: str) -> str:
        path.write_text(new)
        return await diagnostics.after_edit(path, old, new)

    try:
        assert await edit(before, before + "\n") == ""
        broken = before + "nope();\n"
        told = await edit(before, broken)
        assert "4:1 Cannot find name 'nope'." in told
        assert "was wrong" not in told
        assert await edit(broken, broken + "\n") == "", "each problem is told once"
        # Another file changed on the disk, by a command: the next check knows it.
        (root / "b.ts").write_text("export const other = 1;\n")
        assert "no exported member" in await edit(broken, before)
    finally:
        await diagnostics.close()


@pytest.mark.skipif(not PYRIGHT.is_file(), reason="needs uv sync")
async def test_pyright_names_what_the_edit_broke() -> None:
    # A file of this repository that is not on the disk: nothing is written here.
    path = REPO / "src" / "plural" / "never_written.py"
    diagnostics = Diagnostics(REPO, Seatbelt(REPO, home=HOME), wait_s=50)
    before = "from pydantic import BaseModel\n\n\nclass A(BaseModel):\n    x: int\n"
    try:
        told = await diagnostics.after_edit(path, before, before + '\n\ny: int = "no"\n')
        assert "Pyright finds new problems" in told
        assert "8:10" in told
        assert "pydantic" not in told
    finally:
        await diagnostics.close()


async def test_a_project_without_a_checker_is_left_alone(tmp_path: Path) -> None:
    diagnostics = Diagnostics(tmp_path, Seatbelt(tmp_path))
    assert find_server(tmp_path / "a.py", tmp_path, Seatbelt(tmp_path)) is None
    assert await diagnostics.after_edit(tmp_path / "a.py", "", "x: int = ''\n") == ""
    await diagnostics.close()
