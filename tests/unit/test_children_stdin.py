import ast
from pathlib import Path

import plural

STARTS = {"create_subprocess_exec", "create_subprocess_shell", "run", "Popen", "check_output"}


def test_no_child_process_is_given_the_hosts_own_input() -> None:
    """A host started by the app is told what to do over its standard input. A child that
    inherits it can read what was meant for the host, and on Windows cannot even be started
    while the host waits to read: the hand-over of a room hung on a `git` started that way."""
    missing: list[str] = []
    root = Path(plural.__file__).parent
    for file in sorted(root.rglob("*.py")):
        for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            owner = node.func.value
            module = getattr(owner, "id", None) or getattr(owner, "attr", None)
            if node.func.attr not in STARTS or module not in {"asyncio", "subprocess"}:
                continue
            given = {keyword.arg for keyword in node.keywords}
            # `asyncio.run(main())` starts no process; `input=` gives the child a pipe.
            if module == "asyncio" and node.func.attr == "run":
                continue
            if not given & {"stdin", "input"} and None not in given:
                missing.append(f"{file.relative_to(root)}:{node.lineno}")

    assert missing == []
