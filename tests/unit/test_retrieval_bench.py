"""The retrieval benchmark counts what it says it counts."""

import pytest
from benchmarks.retrieval import (
    QUESTIONS,
    Question,
    fake_hub_search,
    measure,
    measure_by_language,
    missed_exact,
)


def test_places_are_counted_by_kind() -> None:
    questions = (
        Question("a", "one", "exact", "en"),
        Question("b", "two", "exact", "ru"),
        Question("c", "three", "paraphrase", "en"),
    )
    found = {"a": ["one", "two"], "b": ["one", "two"], "c": ["one"]}
    exact, paraphrase, translated = measure(lambda asked: found[asked], questions)

    assert (exact.asked, exact.first, exact.found) == (2, 1, 2)
    assert exact.mrr == pytest.approx(0.75)
    assert (paraphrase.asked, paraphrase.found, paraphrase.recall) == (1, 0, 0.0)
    assert (translated.asked, translated.recall, translated.mrr) == (0, 0.0, 0.0)


def test_a_section_counts_only_when_the_search_names_it() -> None:
    questions = (
        Question("a", "one", "exact", "en", "Roles"),
        Question("b", "one", "exact", "en", "Postmortem"),
    )
    found = {"a": ["one#Roles"], "b": ["one"]}
    exact = measure(lambda asked: found[asked], questions)[0]

    assert (exact.found, exact.sections_asked, exact.sections_found) == (2, 2, 1)


def test_questions_are_counted_by_the_language_they_are_asked_in() -> None:
    by_language = {score.group: score for score in measure_by_language(lambda _: ())}

    assert sum(score.asked for score in by_language.values()) == len(QUESTIONS)
    assert all(by_language[lang].asked > 0 for lang in ("en", "ru", "kk", "kk-latn", "zh"))


def test_a_search_by_words_finds_every_spaced_question_in_the_pages_own_words() -> None:
    assert missed_exact(fake_hub_search()) == []
