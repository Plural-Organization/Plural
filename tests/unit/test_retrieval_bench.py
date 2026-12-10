"""The retrieval benchmark counts what it says it counts."""

import pytest
from benchmarks.retrieval import Question, fake_hub_search, measure


def test_places_are_counted_by_kind() -> None:
    questions = (
        Question("a", "one", "exact"),
        Question("b", "two", "exact"),
        Question("c", "three", "paraphrase"),
    )
    found = {"a": ["one", "two"], "b": ["one", "two"], "c": ["one"]}
    exact, paraphrase, translated = measure(lambda asked: found[asked], questions)

    assert (exact.asked, exact.first, exact.found) == (2, 1, 2)
    assert exact.mrr == pytest.approx(0.75)
    assert (paraphrase.asked, paraphrase.found, paraphrase.recall) == (1, 0, 0.0)
    assert (translated.asked, translated.recall, translated.mrr) == (0, 0.0, 0.0)


def test_a_search_by_words_finds_every_question_in_the_pages_own_words() -> None:
    exact = measure(fake_hub_search())[0]
    assert exact.recall == 1.0
