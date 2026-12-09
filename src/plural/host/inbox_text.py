"""What a colleague's inbox item says to the agent: its text and what the sender attached, as one
piece of text that goes inside the untrusted `<inbox_item>` wrapper (ADR 0026)."""

from collections.abc import Sequence

from plural.protocol.hub import BranchRef, CardRef, InboxAttachment, QuoteRef, RoomRef


def _quoted(text: str) -> str:
    return "\n".join(f"  > {line}" for line in text.splitlines() or [""])


def _line(attachment: InboxAttachment) -> str:
    match attachment:
        case RoomRef(room_id=room, channel_id=channel):
            return f"- their shared session {room} in channel {channel}"
        case BranchRef(repo=repo, branch=branch):
            return f"- branch {branch} of {repo}"
        case CardRef(room_id=room, text=text):
            return f"- the card of their session {room}:\n{_quoted(text)}"
        case QuoteRef(text=text, source=source):
            return f"- a piece they picked{f' from {source}' if source else ''}:\n{_quoted(text)}"


def item_text(text: str, attachments: Sequence[InboxAttachment]) -> str:
    if not attachments:
        return text
    return "\n".join([text, "", "They attached:", *(_line(item) for item in attachments)])
