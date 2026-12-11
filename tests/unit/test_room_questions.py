"""The host takes Plural's questions for its room, and drops those Plural stopped waiting for."""

from datetime import UTC, datetime

from plural.host.room_questions import RoomQuestions
from plural.protocol.hub import RoomQuestion, RoomQuestionPage


def question(id: str) -> RoomQuestion:
    return RoomQuestion(
        id=id,
        organization_id="org_1",
        channel_id="ch_1",
        room_id="r_1",
        asked_by="a_dev",
        asked_by_name="Dev",
        text="status?",
        open=True,
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )


class Hub:
    def __init__(self) -> None:
        self.pending: list[RoomQuestion] = []

    async def forward(
        self,
        method: str,
        path: str,
        data: bytes = b"",
        *,
        query: str = "",
        idempotency_key: str | None = None,
        timeout: float | None = None,
    ) -> bytes:
        return RoomQuestionPage(items=tuple(self.pending)).model_dump_json().encode()


async def test_a_question_no_longer_pending_is_taken_down_once() -> None:
    hub = Hub()
    taken: list[str] = []
    gone: list[str] = []

    async def on_question(q: RoomQuestion) -> None:
        taken.append(q.id)

    async def on_gone(id: str) -> None:
        gone.append(id)

    questions = RoomQuestions(hub, "r_1", on_question, lambda: "ch_1", on_gone=on_gone)
    hub.pending = [question("rq_1")]
    await questions.take()
    await questions.take()
    hub.pending = []
    await questions.take()
    await questions.take()
    assert (taken, gone) == (["rq_1"], ["rq_1"])
