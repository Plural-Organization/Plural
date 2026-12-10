"""What an agent may put in a question to a person."""

import pytest
from pydantic import ValidationError

from plural.agent.tools.extra.people import AskArgs
from plural.protocol.models import QUESTION_LABEL, QuestionOption


def test_an_answer_may_be_a_whole_sentence() -> None:
    label = (
        "Полностью переработать модуль авторизации: короткоживущие токены, ротация "
        "refresh-токенов и тесты всех сценариев входа и выхода"
    )
    assert 80 < len(label) <= QUESTION_LABEL
    assert QuestionOption(label=label).label == label


def test_an_answer_longer_than_the_limit_is_refused() -> None:
    with pytest.raises(ValidationError):
        QuestionOption(label="x" * (QUESTION_LABEL + 1))


def test_the_agent_is_told_the_limits() -> None:
    described = AskArgs.model_json_schema()["properties"]["questions"]["description"]
    assert str(QUESTION_LABEL) in described
    assert "300" in described
