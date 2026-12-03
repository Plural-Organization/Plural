import base64
import json

import pytest

from plural.agent.loop.messages import UserTurn, to_llm
from plural.agent.providers.api.anthropic.adapter import AnthropicProvider, to_messages
from plural.agent.providers.base import LlmImage, LlmMessage, LlmRequest
from plural.agent.providers.cli.claude_code import _input  # pyright: ignore[reportPrivateUsage]
from plural.host.attachments import (
    UploadError,
    Uploads,
    as_text,
    document_type,
    image_type,
    kind_of,
)
from plural.protocol.models import Actor, ActorKind, Origin, Provenance, Role


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (b"\x89PNG\r\n\x1a\n...", "image/png"),
        (b"\xff\xd8\xff\xe0...", "image/jpeg"),
        (b"GIF89a...", "image/gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"just some text", None),
        (b"", None),
    ],
)
def test_images_are_recognised_by_their_bytes(data: bytes, expected: str | None) -> None:
    assert image_type(data) == expected


PDF = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<>>\nendobj\n%%EOF\n"


@pytest.mark.parametrize(
    ("data", "kind"),
    [
        (b"hello\n", "text"),
        (b"", "text"),
        (b'{"codeword": "OTTER-88"}', "text"),
        ("name,value\nпривет,你好\n".encode(), "text"),
        (b"\xef\xbb\xbfwith a BOM", "text"),
        ("utf-16 text".encode("utf-16"), "text"),
        (b"caf\xe9 in latin-1", "text"),
        (b"\x89PNG\r\n\x1a\n\x00\x00", "image"),
        (PDF, "document"),
        (b"\x00\x00junk before%PDF-1.7", "document"),
        (b"PK\x03\x04\x14\x00\x00\x00\x08\x00", None),
        (b"\x7fELF\x02\x01\x01\x00\x00\x00", None),
        (bytes(range(256)) * 4, None),
    ],
)
def test_an_attachment_is_told_by_its_bytes(data: bytes, kind: str | None) -> None:
    assert kind_of(data) == kind


def test_a_pdf_is_known_by_its_header() -> None:
    assert document_type(PDF) == "application/pdf"
    assert document_type(b"plain text about %PDF- far later" + b" " * 2000) == "application/pdf"
    assert document_type(b" " * 2000 + b"%PDF-1.4") is None


def test_long_text_is_cut_with_a_note_rather_than_refused() -> None:
    assert as_text(b"short", 100) == "short"
    text = as_text(b"a" * 5000, 1000)
    assert text.startswith("a" * 1000)
    assert "a" * 1001 not in text
    assert "[... cut here: only the first 1 KB of 5 KB]" in text
    # A cut through a character leaves no half of it behind.
    cut = as_text("ж".encode() * 10, 5)
    assert cut.startswith("жж")
    assert "�" not in cut
    assert as_text("utf-16 text".encode("utf-16"), 1000) == "utf-16 text"
    assert as_text(b"caf\xe9 cr\xe8me", 1000) == "café crème"


def test_parts_come_together_in_order() -> None:
    uploads = Uploads(max_bytes=100)
    assert uploads.add("p_1", "h", 0, 3, b"ab") is None
    assert uploads.add("p_1", "h", 1, 3, b"cd") is None
    assert uploads.add("p_1", "h", 2, 3, b"e") == b"abcde"
    # Done and forgotten: another last part has nothing to finish.
    with pytest.raises(UploadError, match="out of order"):
        uploads.add("p_1", "h", 2, 3, b"e")


def test_a_part_out_of_order_or_too_much_drops_the_upload() -> None:
    uploads = Uploads(max_bytes=5)
    uploads.add("p_1", "h", 0, 3, b"ab")
    with pytest.raises(UploadError, match="out of order"):
        uploads.add("p_1", "h", 2, 3, b"cd")
    with pytest.raises(UploadError, match="out of order"):
        uploads.add("p_1", "h", 1, 3, b"cd")
    uploads.add("p_1", "h", 0, 2, b"abc")
    with pytest.raises(UploadError, match="exceeds 5 bytes"):
        uploads.add("p_1", "h", 1, 2, b"def")


def test_people_upload_apart_and_starting_again_starts_over() -> None:
    uploads = Uploads(max_bytes=100)
    uploads.add("p_1", "h", 0, 2, b"one")
    uploads.add("p_2", "h", 0, 2, b"two")
    uploads.add("p_1", "h", 0, 2, b"ONE")
    assert uploads.add("p_2", "h", 1, 2, b"!") == b"two!"
    assert uploads.add("p_1", "h", 1, 2, b"!") == b"ONE!"


def test_a_person_has_only_a_few_uploads_open() -> None:
    uploads = Uploads(max_bytes=100)
    for index in range(Uploads.PER_PERSON + 1):
        uploads.add("p_1", f"h{index}", 0, 2, b"x")
    with pytest.raises(UploadError):
        uploads.add("p_1", "h0", 1, 2, b"y")
    assert uploads.add("p_1", f"h{Uploads.PER_PERSON}", 1, 2, b"y") == b"xy"


PDF_PART = LlmImage(media_type="application/pdf", data=base64.b64encode(PDF).decode())
PICTURE = LlmImage(media_type="image/png", data="iVBORw0KGgo=")


def test_anthropic_reads_a_pdf_as_a_document() -> None:
    [message] = to_messages([LlmMessage(role="user", content="read", images=(PDF_PART, PICTURE))])
    blocks = json.loads(json.dumps(dict(message)["content"]))
    assert blocks[0] == {
        "type": "document",
        "source": {"type": "base64", "media_type": "application/pdf", "data": PDF_PART.data},
    }
    assert blocks[1]["type"] == "image"


def test_only_anthropic_itself_is_trusted_with_pdfs() -> None:
    assert AnthropicProvider(api_key="k").supports_documents
    assert AnthropicProvider(api_key="k", base_url="https://api.anthropic.com").supports_documents
    assert not AnthropicProvider(
        api_key="k", base_url="https://api.kimi.com/anthropic"
    ).supports_documents
    # An address that only mentions anthropic.com is not Anthropic's.
    for lookalike in (
        "https://evil.example/anthropic.com",
        "https://anthropic.com.evil.example",
        "https://notanthropic.com",
    ):
        assert not AnthropicProvider(api_key="k", base_url=lookalike).supports_documents


def test_claude_code_is_sent_a_pdf_as_a_document_block() -> None:
    request = LlmRequest(
        system="s", messages=(LlmMessage(role="user", content="read", images=(PDF_PART,)),)
    )
    line = json.loads(_input(request))
    blocks = line["message"]["content"]
    assert {"type": "text", "text": "[document 1]"} in blocks
    assert blocks[-1]["type"] == "document"
    assert blocks[-1]["source"]["media_type"] == "application/pdf"


def _turn(*images: LlmImage) -> UserTurn:
    return UserTurn(
        id="pm_1",
        author=Actor(id="p_1", kind=ActorKind.HUMAN, name="ana"),
        provenance=Provenance(initiator_id="p_1", initiator_role=Role.HOST, origin=Origin.DIRECT),
        text="read these",
        images=images,
    )


def test_a_model_that_cannot_read_pdfs_is_sent_a_note_instead() -> None:
    [kept] = to_llm([_turn(PDF_PART, PICTURE)])
    assert kept.images == (PDF_PART, PICTURE)
    [left] = to_llm([_turn(PDF_PART, PICTURE)], documents=False)
    assert left.images == (PICTURE,)
    assert "[1 PDF(s) left out: this model cannot read PDFs]" in left.content
