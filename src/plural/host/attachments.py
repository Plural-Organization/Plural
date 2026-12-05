import asyncio
import codecs
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final, Literal

from plural.agent.providers.base import PDF, DocumentType, ImageType

IMAGE_SIGNATURES: Final[tuple[tuple[bytes, ImageType], ...]] = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)
# What a person is told can be attached, when a file is none of it.
SUPPORTED: Final = "images (PNG, JPEG, GIF, WebP), PDFs and text files"
# How much of a file's start is looked at to tell text from binary.
SNIFF_BYTES: Final = 8192

AttachmentKind = Literal["image", "document", "text"]


def image_type(data: bytes) -> ImageType | None:
    """The media type of a PNG, JPEG, GIF or WebP image, judged by its bytes, not its name."""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return next((kind for magic, kind in IMAGE_SIGNATURES if data.startswith(magic)), None)


def document_type(data: bytes) -> DocumentType | None:
    """application/pdf for a PDF, judged by its bytes; a PDF may have a little junk before %PDF."""
    return PDF if b"%PDF-" in data[:1024] else None


def _encoding(data: bytes) -> str | None:
    """How a text file is encoded, if it is text: UTF-16 with its byte order mark, else UTF-8
    (with or without one), provided its start has no NUL and next to no control bytes."""
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return "utf-16"
    head = data[:SNIFF_BYTES]
    if b"\x00" in head:
        return None
    control = sum(1 for byte in head if byte < 9 or 13 < byte < 32)
    return "utf-8-sig" if control <= len(head) / 100 else None


def kind_of(data: bytes) -> AttachmentKind | None:
    """What an attachment is, by its bytes: a picture, a PDF, text, or (None) none of these."""
    if image_type(data) is not None:
        return "image"
    if document_type(data) is not None:
        return "document"
    return "text" if _encoding(data) is not None else None


def as_text(data: bytes, limit: int) -> str:
    """A text attachment for the prompt: decoded, and cut after `limit` bytes with a note."""
    shown = data[:limit]
    encoding = _encoding(data) or "utf-8-sig"
    try:
        text = shown.decode(encoding)
    except UnicodeDecodeError as error:
        # Not UTF-8 before the cut: an older single-byte file, read as Windows-1252 would.
        broken_inside = encoding == "utf-8-sig" and error.start < len(shown) - 3
        text = shown.decode("cp1252" if broken_inside else encoding, errors="replace")
    if len(data) > limit:
        # The cut may split a character; drop what is left of it.
        text = text.rstrip("�")
        text += f"\n[... cut here: only the first {size_text(limit)} of {size_text(len(data))}]"
    return text


def size_text(count: int) -> str:
    if count >= 1_000_000:
        return f"{count / 1_000_000:.1f} MB"
    return f"{max(1, round(count / 1000))} KB"


class UploadError(Exception):
    pass


@dataclass
class _Upload:
    parts: int
    received: list[bytes] = field(default_factory=list[bytes])
    size: int = 0


class Uploads:
    """Files sent in parts, one `file.attach` each, since one WebSocket frame holds at most 4 MB.

    The parts of a file come in order and it is whole once its last part is in. A person may
    have a few files on the way at once; past that the oldest is dropped.
    """

    PER_PERSON: Final = 8

    def __init__(self, max_bytes: int) -> None:
        self._max_bytes = max_bytes
        self._open: OrderedDict[tuple[str, str], _Upload] = OrderedDict()

    def add(self, owner: str, sha256: str, part: int, parts: int, data: bytes) -> bytes | None:
        """Takes one part; returns the whole file once the last one is in."""
        key = (owner, sha256)
        if part == 0:
            self._open.pop(key, None)
            self._open[key] = _Upload(parts)
            self._trim(owner)
        upload = self._open.get(key)
        if upload is None or upload.parts != parts or part != len(upload.received):
            self._open.pop(key, None)
            raise UploadError("a part of the upload came out of order; send the file again")
        upload.received.append(data)
        upload.size += len(data)
        if upload.size > self._max_bytes:
            del self._open[key]
            raise UploadError(f"attachment exceeds {self._max_bytes} bytes")
        if len(upload.received) < parts:
            return None
        del self._open[key]
        return b"".join(upload.received)

    def _trim(self, owner: str) -> None:
        mine = [key for key in self._open if key[0] == owner]
        for key in mine[: max(0, len(mine) - self.PER_PERSON)]:
            del self._open[key]


class AttachmentVault:
    def __init__(self, root: Path) -> None:
        self._root = root

    async def save(self, attachment_id: str, data: bytes) -> None:
        await asyncio.to_thread(self._write, self._root / attachment_id, data)

    async def read(self, attachment_id: str) -> bytes:
        return await asyncio.to_thread((self._root / attachment_id).read_bytes)

    @staticmethod
    def _write(path: Path, data: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.write_bytes(data)
