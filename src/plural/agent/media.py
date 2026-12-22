"""What a file is, judged by its bytes and not by its name."""

import base64
import codecs
from typing import Final

from plural.agent.providers.base import PDF, DocumentType, ImageType, LlmImage

# How a result that came with a picture or a PDF says so.
SHOWN: Final = "shown with this result"

IMAGE_SIGNATURES: Final[tuple[tuple[bytes, ImageType], ...]] = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)
# How much of a file's start is looked at to tell text from binary.
SNIFF_BYTES: Final = 8192


def image_type(data: bytes) -> ImageType | None:
    """The media type of a PNG, JPEG, GIF or WebP image, judged by its bytes, not its name."""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return next((kind for magic, kind in IMAGE_SIGNATURES if data.startswith(magic)), None)


def document_type(data: bytes) -> DocumentType | None:
    """application/pdf for a PDF, judged by its bytes; a PDF may have a little junk before %PDF."""
    return PDF if b"%PDF-" in data[:1024] else None


def text_encoding(data: bytes) -> str | None:
    """How a text file is encoded, if it is text: UTF-16 with its byte order mark, else UTF-8
    (with or without one), provided its start has no NUL and next to no control bytes."""
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return "utf-16"
    head = data[:SNIFF_BYTES]
    if b"\x00" in head:
        return None
    control = sum(1 for byte in head if byte < 9 or 13 < byte < 32)
    return "utf-8-sig" if control <= len(head) / 100 else None


def picture(data: bytes, media_type: ImageType | DocumentType) -> LlmImage:
    return LlmImage(media_type=media_type, data=base64.b64encode(data).decode())
