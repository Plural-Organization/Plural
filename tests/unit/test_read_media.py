"""Pictures, PDFs and notebooks read from the workspace, and how each provider is sent them."""

import base64
import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from plural.agent.context import trimming
from plural.agent.context.trimming import GONE, trimmed
from plural.agent.loop.messages import AssistantTurn, Message, ToolResultTurn, to_llm
from plural.agent.media import SHOWN
from plural.agent.providers.api.anthropic.adapter import to_messages as to_anthropic
from plural.agent.providers.api.openai_compat.adapter import to_messages as to_openai
from plural.agent.providers.base import ToolCallRequest
from plural.agent.sandbox.base import Workspace
from plural.agent.sandbox.local import LocalBackend
from plural.agent.tools.base import ToolCtx, ToolError, ToolResult
from plural.agent.tools.core import read
from plural.host.history import replay
from plural.protocol.events import EventRecord, MessageEnded, ToolEnded, ToolStarted
from plural.protocol.models import ToolCallView, ToolRisk

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 40


async def reading(tmp_path: Path, name: str, data: bytes) -> ToolResult:
    (tmp_path / name).write_bytes(data)
    ctx = ToolCtx(workspace=Workspace.at(tmp_path), backend=LocalBackend())
    return await read.ReadTool().run(read.ReadArgs(path=name), ctx)


async def test_a_picture_and_a_pdf_come_beside_the_text(tmp_path: Path) -> None:
    shot = await reading(tmp_path, "shot.png", PNG)
    assert SHOWN in shot.content
    [image] = shot.images
    assert (image.media_type, base64.b64decode(image.data)) == ("image/png", PNG)
    [document] = (await reading(tmp_path, "a.pdf", b"%PDF-1.7 x")).images
    assert document.document


async def test_text_that_names_a_format_is_text(tmp_path: Path) -> None:
    result = await reading(tmp_path, "sniff.py", b'KIND = b"%PDF-"\n')
    assert result.images == ()
    assert "KIND" in result.content


async def test_a_picture_too_large_and_a_binary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(read, "MAX_IMAGE_BYTES", 10)
    with pytest.raises(ToolError, match="smaller copy"):
        await reading(tmp_path, "shot.png", PNG)
    assert "binary file of 4 bytes" in (await reading(tmp_path, "x.bin", b"a\x00\x01b")).content


async def test_a_picture_too_tall_for_the_providers_is_not_shown(tmp_path: Path) -> None:
    header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + (1200).to_bytes(4) + (9000).to_bytes(4)
    with pytest.raises(ToolError, match="1,200 by 9,000 pixels"):
        await reading(tmp_path, "page.png", header + b"\x00" * 40)


async def test_a_notebook_is_read_by_cells(tmp_path: Path) -> None:
    cells = [
        {"cell_type": "markdown", "source": ["# Sales\n", "by month"]},
        {
            "cell_type": "code",
            "source": "plot()",
            "outputs": [
                {"output_type": "stream", "text": ["done\n"]},
                {"data": {"image/png": base64.b64encode(PNG).decode(), "text/plain": ["<Fig>"]}},
                {"ename": "ValueError", "evalue": "no data"},
            ],
        },
    ]
    result = await reading(tmp_path, "a.ipynb", json.dumps({"cells": cells}).encode())
    for text in ("# Sales", "plot()", "done", "<Fig>", "ValueError: no data", "[picture 1, "):
        assert text in result.content
    assert len(result.images) == 1
    # After a restart only the text is left, and it says that the picture is not.
    call = ToolCallView(id="c1", name="read", risk=ToolRisk.READ)
    log = [
        MessageEnded(run_id="r", message_id="m", text=""),
        ToolStarted(run_id="r", call=call),
        ToolEnded(run_id="r", call_id="c1", ok=True, output=result.content),
    ]
    now = datetime.now(UTC)
    records = [
        EventRecord(seq=seq, id=f"ev_{seq}", ts=now, actor_id=None, event=event)
        for seq, event in enumerate(log, start=1)
    ]
    replayed = replay(records, names={}, texts={})
    assert any(isinstance(m, ToolResultTurn) and m.content.endswith(GONE) for m in replayed)
    assert '{"cells": 3}' in (await reading(tmp_path, "b.ipynb", b'{"cells": 3}')).content


async def test_a_notebook_too_deep_or_with_half_a_character_is_still_read(tmp_path: Path) -> None:
    deep = b'{"cells": ' + b"[" * 200_000 + b"]" * 200_000 + b"}"
    assert '"cells"' in (await reading(tmp_path, "deep.ipynb", deep)).content
    half = b'{"cells": [{"cell_type": "code", "source": "x = \\ud83d"}]}'
    assert "x = ?" in (await reading(tmp_path, "half.ipynb", half)).content


async def turns(tmp_path: Path, rounds: int = 1) -> list[Message]:
    result = await reading(tmp_path, "shot.png", PNG)
    made: list[Message] = []
    for number in range(rounds):
        calls = tuple(
            ToolCallRequest(id=f"{side}{number}", name="read", args={"path": f"{side}{number}.png"})
            for side in "ab"
        )
        made.append(AssistantTurn(tool_calls=calls))
        made += [
            ToolResultTurn(
                call_id=call.id, name="read", content=result.content, images=result.images
            )
            for call in calls
        ]
    return made


async def test_anthropic_takes_it_in_the_result(tmp_path: Path) -> None:
    sent = json.loads(json.dumps(to_anthropic(to_llm(await turns(tmp_path)))))
    results = sent[-1]["content"]
    assert [block["type"] for block in results] == ["tool_result", "tool_result"]
    assert [part["type"] for part in results[0]["content"]] == ["text", "image"]


async def test_openai_takes_it_after_the_last_result(tmp_path: Path) -> None:
    sent = json.loads(json.dumps(to_openai("", to_llm(await turns(tmp_path, 2)))))
    roles = [message["role"] for message in sent]
    assert roles == ["system", *["assistant", "tool", "tool", "user"] * 2]
    assert [part["type"] for part in sent[4]["content"]] == ["text", "image_url", "image_url"]


async def test_old_pictures_are_let_go(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sent = [turn for turn in trimmed(await turns(tmp_path, 21)) if isinstance(turn, ToolResultTurn)]
    assert sent[0].images == ()
    assert GONE in sent[0].content
    assert len(sent[-1].images) == 1
    monkeypatch.setattr(trimming, "PICTURE_CHARS", len(sent[-1].images[0].data))
    sent = [turn for turn in trimmed(await turns(tmp_path)) if isinstance(turn, ToolResultTurn)]
    assert [len(turn.images) for turn in sent] == [0, 1]
