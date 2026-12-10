"""How well a search over the team's context finds the page an agent needs (ADR 0027).

    uv run python -m benchmarks.retrieval           # print the numbers, by kind of query
    uv run python -m benchmarks.retrieval --check   # fail when an exact query misses

A small team's pages and the questions an agent would ask of them. Each question names the one page
that answers it and is of one kind:

- `exact`: the page's own words. A search by words must find these.
- `paraphrase`: the same thing in other words ("login" for a page about "authentication").
- `translated`: asked in the other language than the page is written in.

The last two are what a search by words cannot do; their numbers are the room a search by meaning
has. The fake hub's search stands in here. Another search is measured by passing `measure` its own
`Search`: pages in, then for each question the ids it found, best first.
"""

import argparse
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Final, Literal

from tests.integration.test_fake_hub_chat import org_with_two

Kind = Literal["exact", "paraphrase", "translated"]
KINDS: Final[tuple[Kind, ...]] = ("exact", "paraphrase", "translated")
TOP: Final = 5


@dataclass(frozen=True, slots=True)
class Page:
    key: str
    title: str
    body: str


@dataclass(frozen=True, slots=True)
class Question:
    asked: str
    page: str
    kind: Kind


PAGES: Final = (
    Page(
        "auth",
        "Authentication",
        "Access tokens live for 15 minutes. The refresh token lives for 30 days and is rotated on "
        "every use. Sessions are kept in Redis under session:<account>.",
    ),
    Page(
        "deploy",
        "Deploying the backend",
        "Merge to main builds an image. Staging takes it at once; production is promoted by hand "
        "with `make promote` after the smoke tests pass. Roll back with `make rollback`.",
    ),
    Page(
        "oncall",
        "On-call rota",
        "One engineer is on call for a week, Monday to Monday. Pages go to the phone through "
        "PagerDuty. Swap a shift in the #oncall channel at least a day ahead.",
    ),
    Page(
        "style",
        "Python code style",
        "Ruff formats and lints, line length 100. Pyright runs in strict mode. Comments say why, "
        "not what. No bare except.",
    ),
    Page(
        "billing",
        "Billing and invoices",
        "Customers are charged on the first of the month through Stripe. An invoice that fails "
        "is retried three times over a week, then the workspace becomes read-only.",
    ),
    Page(
        "db",
        "Database migrations",
        "Alembic migrations are written by hand and reviewed by a second person. A migration "
        "must be backwards compatible with the release before it. Never drop a column in the "
        "same release that stops writing it.",
    ),
    Page(
        "glossary",
        "Glossary",
        "A room is one agent session with its people. The hub is the server that knows accounts "
        "and organizations. The host is the computer the agent runs on.",
    ),
    Page(
        "release",
        "Как мы выпускаем релизы",
        "Релиз выходит по четвергам. Ветка release-x.y.z собирает готовые изменения, тег ставится "
        "на main после слияния. Список изменений пишет тот, кто ведёт релиз.",
    ),
    Page(
        "support",
        "Поддержка клиентов",
        "На обращение отвечаем в течение четырёх часов в рабочее время. Возврат денег делает "
        "только руководитель поддержки. Жалобы на оплату передаём в финансовый отдел.",
    ),
    Page(
        "hiring",
        "Найм инженеров",
        "Сначала звонок на полчаса, потом тестовое задание на два часа, потом встреча с командой. "
        "Ответ кандидату даём за три рабочих дня.",
    ),
)

QUESTIONS: Final = (
    Question("refresh token rotated", "auth", "exact"),
    Question("make promote production", "deploy", "exact"),
    Question("on call shift swap", "oncall", "exact"),
    Question("ruff line length", "style", "exact"),
    Question("invoice retried Stripe", "billing", "exact"),
    Question("alembic backwards compatible", "db", "exact"),
    Question("релиз по четвергам", "release", "exact"),
    Question("возврат денег", "support", "exact"),
    Question("тестовое задание кандидату", "hiring", "exact"),
    Question("how long does a login last", "auth", "paraphrase"),
    Question("ship a new version to prod", "deploy", "paraphrase"),
    Question("who gets woken up when the service is down", "oncall", "paraphrase"),
    Question("what happens when a card payment is declined", "billing", "paraphrase"),
    Question("removing a field from a table safely", "db", "paraphrase"),
    Question("когда выкатываем новую версию", "release", "paraphrase"),
    Question("как быстро нужно реагировать на тикет", "support", "paraphrase"),
    Question("как проходит собеседование", "hiring", "paraphrase"),
    Question("сколько живёт токен доступа", "auth", "translated"),
    Question("как откатить выкладку", "deploy", "translated"),
    Question("миграции базы данных", "db", "translated"),
    Question("release day and who writes the changelog", "release", "translated"),
    Question("refund policy", "support", "translated"),
    Question("interview steps for engineers", "hiring", "translated"),
)

# Finds the pages for a question: their keys, best first.
Search = Callable[[str], Sequence[str]]


@dataclass(frozen=True, slots=True)
class Score:
    kind: Kind
    asked: int
    first: int
    found: int
    reciprocal: float

    @property
    def recall_at_1(self) -> float:
        return self.first / self.asked if self.asked else 0.0

    @property
    def recall(self) -> float:
        return self.found / self.asked if self.asked else 0.0

    @property
    def mrr(self) -> float:
        return self.reciprocal / self.asked if self.asked else 0.0


def measure(search: Search, questions: Sequence[Question] = QUESTIONS) -> tuple[Score, ...]:
    """Each kind's share of questions answered by the first page, by one of the first `TOP`, and
    the mean of 1/place of the right page (0 when it is not among them)."""
    scores: list[Score] = []
    for kind in KINDS:
        asked = first = found = 0
        reciprocal = 0.0
        for question in questions:
            if question.kind != kind:
                continue
            asked += 1
            keys = list(search(question.asked))[:TOP]
            if question.page in keys:
                place = keys.index(question.page) + 1
                found += 1
                first += place == 1
                reciprocal += 1 / place
        scores.append(Score(kind, asked, first, found, reciprocal))
    return tuple(scores)


def fake_hub_search(pages: Sequence[Page] = PAGES) -> Search:
    """The public fake hub with the pages in one channel, searched as a room of it would."""
    hub, _, channel = org_with_two()
    path = f"/v1/channels/{channel}/context"
    keys: dict[str, str] = {}
    for page in pages:
        made = hub.send("a_bob", "POST", path, {"title": page.title, "body": page.body})
        keys[made.json()["id"]] = page.key

    def search(asked: str) -> Sequence[str]:
        reply = hub.client.get(
            f"{path}/search", params={"q": asked}, headers={"x-plural-fake-account": "a_bob"}
        )
        if reply.status_code != 200:
            return ()
        return [keys[hit["entry"]["id"]] for hit in reply.json()["items"]]

    return search


def report(scores: Sequence[Score]) -> str:
    lines = [f"{'kind':<12}{'asked':>6}{'first':>8}{'top ' + str(TOP):>8}{'MRR':>8}"]
    lines.extend(
        f"{score.kind:<12}{score.asked:>6}{score.recall_at_1:>8.0%}{score.recall:>8.0%}"
        f"{score.mrr:>8.2f}"
        for score in scores
    )
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="How well context search finds the page")
    parser.add_argument("--check", action="store_true", help="fail when an exact query misses")
    args = parser.parse_args(argv)
    scores = measure(fake_hub_search())
    print(report(scores))
    exact = next(score for score in scores if score.kind == "exact")
    if args.check and exact.recall < 1.0:
        print(f"{exact.asked - exact.found} exact question(s) did not find their page")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
