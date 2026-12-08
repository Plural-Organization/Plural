"""Plural's questions for this room (plan stage 4.2, ADR 0032): someone in the team's chat asked
Plural, and Plural asks this room's agent. The host takes them from the hub every few seconds and
puts each through the same path as a question from another session: the owner lets it in, unless
the room is open and takes the team's asks; the agent's answer goes back to the hub.
"""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Final

import structlog

from plural.host.hub import HubRefused, HubUnreachable
from plural.host.team_context import Forward
from plural.protocol.hub import RoomQuestion, RoomQuestionAnswer, RoomQuestionPage

log = structlog.get_logger(__name__)

POLL_S: Final = 5.0
# Plural, as who asks in the room's own records: no one connected, never a seat.
PLURAL_PEER: Final = "p_plural"


class RoomQuestions:
    def __init__(
        self,
        client: Forward,
        room: str,
        on_question: Callable[[RoomQuestion], Awaitable[object]],
        channel: Callable[[], str | None] = lambda: None,
        on_gone: Callable[[str], Awaitable[object]] | None = None,
    ) -> None:
        self._on_gone = on_gone
        self._client = client
        self._room = room
        self._on_question = on_question
        self._channel = channel
        self._taken: set[str] = set()

    def follow(self, channel: Callable[[], str | None]) -> None:
        self._channel = channel

    def _path(self, channel: str) -> str:
        return f"/v1/channels/{channel}/rooms/{self._room}/questions"

    async def take(self) -> None:
        channel = self._channel()
        if not channel:
            return
        try:
            reply = await self._client.forward("GET", self._path(channel))
        except (HubUnreachable, HubRefused) as error:
            log.debug("room_questions.not_taken", reason=str(error))
            return
        pending = RoomQuestionPage.model_validate_json(reply).items
        # Taken and no longer pending: answered here, or Plural stopped waiting for it.
        gone = self._taken - {question.id for question in pending}
        self._taken -= gone
        if self._on_gone is not None:
            for question_id in gone:
                await self._on_gone(question_id)
        for question in pending:
            if question.id in self._taken:
                continue
            self._taken.add(question.id)
            await self._on_question(question)

    async def answer(self, question_id: str, text: str, *, declined: bool = False) -> None:
        channel = self._channel()
        if not channel:
            return
        body = RoomQuestionAnswer(text=text[:8000], declined=declined)
        try:
            await self._client.forward(
                "POST",
                f"{self._path(channel)}/{question_id}/answer",
                body.model_dump_json().encode(),
            )
        except (HubUnreachable, HubRefused) as error:
            # Taken again on the next poll after a restart; this run's answer is lost.
            self._taken.discard(question_id)
            log.warning("room_questions.not_answered", question=question_id, reason=str(error))

    async def run(self) -> None:
        while True:
            await self.take()
            await asyncio.sleep(POLL_S)
