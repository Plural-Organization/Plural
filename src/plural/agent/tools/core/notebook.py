"""A Jupyter notebook as text: its cells with what they printed, without the JSON around them."""

import base64
import binascii
import json
from typing import Final

from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError

from plural.agent.media import SHOWN, image_type, picture
from plural.agent.providers.base import LlmImage

# How many of the pictures the cells drew are shown, and what they may weigh together.
MAX_PICTURES: Final = 4
MAX_PICTURE_BYTES: Final = 3_750_000
# How much of one output is kept.
OUTPUT_CHARS: Final = 2_000
NOTE: Final = (
    "[This is a view of the notebook. The file is JSON: to change a cell, edit it with a short "
    "Python command, not with `edit` on the lines below.]"
)

Lines = str | list[str]


class _Loose(BaseModel):
    model_config = ConfigDict(extra="ignore")


class _Output(_Loose):
    text: Lines = ""
    data: dict[str, JsonValue] = Field(default_factory=dict[str, JsonValue])
    ename: str = ""
    evalue: str = ""


class _Cell(_Loose):
    cell_type: str
    source: Lines = ""
    outputs: list[_Output] = Field(default_factory=list[_Output])


class _Notebook(_Loose):
    cells: list[_Cell]


def _joined(lines: JsonValue) -> str:
    if isinstance(lines, list):
        return "".join(line for line in lines if isinstance(line, str))
    return lines if isinstance(lines, str) else ""


def notebook(data: bytes) -> tuple[str, tuple[LlmImage, ...]] | None:
    """The cells as text and the pictures they drew; None for a file that is no notebook."""
    try:
        cells = _Notebook.model_validate(json.loads(data)).cells
    except (ValueError, ValidationError, RecursionError):
        return None
    parts = [NOTE]
    pictures: list[LlmImage] = []
    room = MAX_PICTURE_BYTES
    for number, cell in enumerate(cells):
        parts.append(f"--- cell {number} ({cell.cell_type})\n{_joined(_plain(cell.source))}")
        for output in cell.outputs:
            text = _joined(_plain(output.text)) or _joined(output.data.get("text/plain"))
            if output.ename:
                text = f"{output.ename}: {output.evalue}"
            if len(text) > OUTPUT_CHARS:
                text = f"{text[:OUTPUT_CHARS]}\n[{len(text) - OUTPUT_CHARS} more characters]"
            if text:
                parts.append(f"output:\n{text}")
            drawn = _picture(output)
            if drawn is None:
                continue
            if len(pictures) < MAX_PICTURES and len(drawn) <= room:
                kind = image_type(drawn)
                assert kind is not None
                pictures.append(picture(drawn, kind))
                room -= len(drawn)
                parts.append(f"[picture {len(pictures)}, {SHOWN}]")
            else:
                parts.append("[a picture, not shown]")
    # Half of a character, which JSON can hold and UTF-8 cannot.
    return "\n".join(parts).encode(errors="replace").decode(), tuple(pictures)


def _plain(lines: Lines) -> JsonValue:
    return list[JsonValue](lines) if isinstance(lines, list) else lines


def _picture(output: _Output) -> bytes | None:
    for kind in ("image/png", "image/jpeg"):
        encoded = _joined(output.data.get(kind))
        if not encoded:
            continue
        try:
            data = base64.b64decode(encoded)
        except (binascii.Error, ValueError):
            return None
        return data if image_type(data) is not None else None
    return None
