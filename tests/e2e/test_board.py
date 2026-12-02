import base64
import hashlib

import pytest

from plural.client.connection import CommandRejected
from plural.protocol.commands import BoardClear, BoardDraw, BoardErase, BoardOpen, CursorSet
from plural.protocol.envelope import ErrorCode
from plural.protocol.events import (
    BoardCleared,
    BoardErased,
    BoardOpened,
    BoardStroked,
    ParticipantCursor,
    SessionSnapshot,
)
from plural.protocol.models import BoardCursor, BoardShape, CursorSurface, Role
from tests.e2e.support import Session

LINE = BoardDraw(color="#b9b4ff", width=3, points=(0.1, 0.1, 0.5, 0.4, 0.9, 0.2))


async def test_opening_the_board_shows_it_to_everyone_each_time(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    await guest.client.send(BoardOpen(open=True))
    opened = await owner.next(BoardOpened)
    assert (opened.open, opened.by) == (True, guest.client.projection.me_id)
    await guest.client.send(BoardOpen(open=True))
    await owner.next(BoardOpened)
    await guest.client.send(BoardOpen(open=False))
    await owner.next(BoardOpened)
    await guest.client.send(BoardOpen(open=False))
    await guest.client.send(BoardOpen(open=True))
    await owner.next(BoardOpened)
    assert [e.open for e in owner.events if isinstance(e, BoardOpened)] == [True, True, False, True]


async def test_shapes_and_text_keep_what_they_need(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    wipe = BoardDraw(
        kind=BoardShape.ERASE, color="#ffffff", width=9, points=(0.1, 0.1, 0.2, 0.2, 0.3, 0.1)
    )
    await guest.client.send(wipe)
    assert (await owner.next(BoardStroked)).stroke.kind is BoardShape.ERASE
    box = BoardDraw(kind=BoardShape.RECT, color="#ffffff", width=2, points=(0.1, 0.1, 0.4, 0.3))
    await guest.client.send(box)
    assert (await owner.next(BoardStroked)).stroke.kind is BoardShape.RECT
    note = BoardDraw(
        kind=BoardShape.TEXT, text="login", color="#ffffff", width=4, points=(0.5, 0.5)
    )
    await guest.client.send(note)
    assert (await owner.next(BoardStroked)).stroke.text == "login"
    for wrong in (
        BoardDraw(
            kind=BoardShape.RECT, color="#ffffff", width=2, points=(0.1, 0.1, 0.2, 0.2, 0.3, 0.3)
        ),
        BoardDraw(kind=BoardShape.TEXT, color="#ffffff", width=2, points=(0.1, 0.1)),
        BoardDraw(text="stray", color="#ffffff", width=2, points=(0.1, 0.1, 0.2, 0.2)),
    ):
        with pytest.raises(CommandRejected) as rejected:
            await guest.client.send(wrong)
        assert rejected.value.error.code is ErrorCode.INVALID


async def test_a_stroke_is_kept_for_people_who_come_later(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    await guest.client.send(LINE)
    stroke = (await owner.next(BoardStroked)).stroke
    assert stroke.author_id == guest.client.projection.me_id
    assert stroke.points == LINE.points
    late = await session.guest("Bek")
    snapshot = next(e for e in late.events if isinstance(e, SessionSnapshot))
    assert [s.id for s in snapshot.state.board.strokes] == [stroke.id]


async def test_only_the_author_or_the_host_erases_a_stroke(session: Session) -> None:
    owner = await session.owner()
    alia = await session.guest("Alia")
    bek = await session.guest("Bek")
    await alia.client.send(LINE)
    stroke = (await owner.next(BoardStroked)).stroke
    with pytest.raises(CommandRejected) as rejected:
        await bek.client.send(BoardErase(stroke_id=stroke.id))
    assert rejected.value.error.code is ErrorCode.FORBIDDEN
    await alia.client.send(BoardErase(stroke_id=stroke.id))
    assert (await owner.next(BoardErased)).stroke_id == stroke.id


async def test_the_host_clears_the_board(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    await guest.client.send(LINE)
    await owner.next(BoardStroked)
    with pytest.raises(CommandRejected):
        await guest.client.send(BoardClear())
    await owner.client.send(BoardClear())
    assert (await owner.next(BoardCleared)).by == owner.client.projection.me_id


async def test_a_stroke_with_half_a_point_is_refused(session: Session) -> None:
    guest = await session.guest("Alia")
    with pytest.raises(CommandRejected) as rejected:
        await guest.client.send(BoardDraw(color="#ffffff", width=2, points=(0.1, 0.2, 0.3)))
    assert rejected.value.error.code is ErrorCode.INVALID


async def test_viewers_point_but_do_not_draw(session: Session) -> None:
    owner = await session.owner()
    viewer = await session.guest("Eve", Role.VIEWER)
    await viewer.client.send(CursorSet(cursor=BoardCursor(x=0.5, y=0.5)))
    cursor = await owner.next(ParticipantCursor)
    assert cursor.cursor == BoardCursor(x=0.5, y=0.5)
    with pytest.raises(CommandRejected) as rejected:
        await viewer.client.send(LINE)
    assert rejected.value.error.code is ErrorCode.FORBIDDEN


async def test_a_pointer_on_the_site_preview_keeps_its_surface(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    await guest.client.send(
        CursorSet(cursor=BoardCursor(x=0.4, y=2.5, surface=CursorSurface.PREVIEW))
    )
    cursor = (await owner.next(ParticipantCursor)).cursor
    assert cursor is not None
    assert cursor.surface is CursorSurface.PREVIEW


async def test_leaving_hides_the_cursor(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    await guest.client.send(
        CursorSet(cursor=BoardCursor(x=0.2, y=0.3, ink=True, color="#ffffff", width=2))
    )
    await owner.next(ParticipantCursor)
    await guest.stop()
    assert (await owner.next(ParticipantCursor)).cursor is None


async def test_points_are_rounded_to_keep_the_log_small(session: Session) -> None:
    owner = await session.owner()
    guest = await session.guest("Alia")
    await guest.client.send(
        BoardDraw(color="#ffffff", width=2, points=(0.123456789, 0.5, 0.987654321, 0.25))
    )
    assert (await owner.next(BoardStroked)).stroke.points == (0.1235, 0.5, 0.9877, 0.25)


async def test_anyone_who_draws_clears_their_own_marks(session: Session) -> None:
    owner = await session.owner()
    alia = await session.guest("Alia")
    bek = await session.guest("Bek")
    await alia.client.send(LINE)
    await owner.next(BoardStroked)
    await bek.client.send(LINE)
    kept = (await owner.next(BoardStroked)).stroke
    await alia.client.send(BoardClear(mine=True))
    cleared = await owner.next(BoardCleared)
    assert cleared.author_id == alia.client.projection.me_id
    assert [s.id for s in owner.client.projection.state.board.strokes] == [kept.id]


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


async def _picture(client: Session, name: str, data: bytes = PNG) -> str:
    from plural.protocol.commands import FileAttach
    from plural.protocol.events import AttachmentAdded

    owner = await client.owner()
    content = base64.b64encode(data).decode()
    await owner.client.send(
        FileAttach(name=name, content_b64=content, sha256=hashlib.sha256(data).hexdigest())
    )
    return (await owner.next(AttachmentAdded)).attachment.id


async def test_a_picture_goes_on_the_board_moves_and_is_handed_out(session: Session) -> None:
    from plural.protocol.commands import AttachmentFetch, BoardMove
    from plural.protocol.events import AttachmentData, BoardMoved

    owner = await session.owner()
    guest = await session.guest("Alia")
    picture = await _picture(session, "sketch.png")
    await owner.client.send(
        BoardDraw(
            kind=BoardShape.IMAGE,
            image=picture,
            color="#ffffff",
            width=2,
            points=(0.1, 0.1, 0.5, 0.4),
        )
    )
    stroke = (await guest.next(BoardStroked)).stroke
    assert (stroke.kind, stroke.image) == (BoardShape.IMAGE, picture)

    await owner.client.send(BoardMove(stroke_id=stroke.id, points=(0.2, 0.2, 0.8, 0.6)))
    assert (await guest.next(BoardMoved)).points == (0.2, 0.2, 0.8, 0.6)

    await guest.client.send(AttachmentFetch(attachment_id=picture))
    data = await guest.next(AttachmentData)
    assert (data.media_type, base64.b64decode(data.content_b64)) == ("image/png", PNG)


async def test_only_pictures_on_the_board_are_handed_out_or_drawn(session: Session) -> None:
    from plural.protocol.commands import AttachmentFetch

    owner = await session.owner()
    guest = await session.guest("Alia")
    private = await _picture(session, "secret.png")
    with pytest.raises(CommandRejected) as rejected:
        await guest.client.send(AttachmentFetch(attachment_id=private))
    assert rejected.value.error.code is ErrorCode.NOT_FOUND
    notes = await _picture(session, "notes.txt", b"plain words")
    with pytest.raises(CommandRejected) as rejected:
        await owner.client.send(
            BoardDraw(
                kind=BoardShape.IMAGE,
                image=notes,
                color="#ffffff",
                width=2,
                points=(0.1, 0.1, 0.5, 0.4),
            )
        )
    assert rejected.value.error.code is ErrorCode.INVALID


async def test_a_picture_sent_with_a_prompt_is_handed_out_to_the_room(session: Session) -> None:
    from plural.protocol.commands import AttachmentFetch, PromptSubmit
    from plural.protocol.events import AttachmentData, PromptAccepted

    owner = await session.owner()
    guest = await session.guest("Alia")
    picture = await _picture(session, "screen.png")
    notes = await _picture(session, "notes.txt", b"plain words")
    with pytest.raises(CommandRejected) as rejected:
        await guest.client.send(AttachmentFetch(attachment_id=picture))
    assert rejected.value.error.code is ErrorCode.NOT_FOUND

    await owner.client.send(PromptSubmit(text="look", attachments=(picture, notes)))
    accepted = await guest.next(PromptAccepted)
    entry = next(e for e in guest.client.projection.state.transcript if e.id == accepted.prompt_id)
    assert entry.attachments == (picture, notes)

    await guest.client.send(AttachmentFetch(attachment_id=picture))
    data = await guest.next(AttachmentData)
    assert (data.attachment_id, base64.b64decode(data.content_b64)) == (picture, PNG)
    # A text file rides along to the agent but is not handed out as a picture.
    with pytest.raises(CommandRejected) as rejected:
        await guest.client.send(AttachmentFetch(attachment_id=notes))
    assert rejected.value.error.code is ErrorCode.NOT_FOUND


async def test_the_owner_fetches_their_own_picture_before_sending_it(session: Session) -> None:
    from plural.protocol.commands import AttachmentFetch
    from plural.protocol.events import AttachmentData

    owner = await session.owner()
    picture = await _picture(session, "draft.png")
    await owner.client.send(AttachmentFetch(attachment_id=picture))
    assert (await owner.next(AttachmentData)).attachment_id == picture


async def test_only_the_author_or_the_host_moves_a_mark(session: Session) -> None:
    from plural.protocol.commands import BoardMove

    owner = await session.owner()
    alia = await session.guest("Alia")
    bek = await session.guest("Bek")
    await alia.client.send(
        BoardDraw(kind=BoardShape.RECT, color="#ffffff", width=2, points=(0.1, 0.1, 0.2, 0.2))
    )
    stroke = (await owner.next(BoardStroked)).stroke
    with pytest.raises(CommandRejected) as rejected:
        await bek.client.send(BoardMove(stroke_id=stroke.id, points=(0.3, 0.3, 0.4, 0.4)))
    assert rejected.value.error.code is ErrorCode.FORBIDDEN
    with pytest.raises(CommandRejected) as rejected:
        await alia.client.send(BoardMove(stroke_id=stroke.id, points=(0.3, 0.3)))
    assert rejected.value.error.code is ErrorCode.INVALID
