"""How well a search over the team's context finds the page an agent needs (ADR 0027).

    uv run python -m benchmarks.retrieval           # print the numbers
    uv run python -m benchmarks.retrieval --check   # fail when an exact query misses

A small team's pages and the questions an agent would ask of them, in the languages its people
write in: English, Russian, Kazakh (in both scripts) and Chinese. Each question names the one page
that answers it, the section when the page is long, and is of one kind:

- `exact`: the page's own words. A search by words must find these.
- `paraphrase`: the same thing in other words ("login" for a page about "authentication").
- `translated`: asked in another language or script than the page is written in.

The last two are what a search by words cannot do; their numbers are the room a search by meaning
has. Chinese is written without spaces, so a search that splits on them misses even its exact
questions: they are counted, and left out of `--check`. The fake hub's search stands in here.
Another search is measured by passing `measure` its own `Search`: for each question the pages it
found, best first, as `key` or `key#Section heading`.

The Kazakh pages and questions were written without a native speaker and want one's review.
"""

import argparse
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Final, Literal

from tests.integration.test_fake_hub_chat import org_with_two

Kind = Literal["exact", "paraphrase", "translated"]
KINDS: Final[tuple[Kind, ...]] = ("exact", "paraphrase", "translated")
# The language a question is asked in; `kk-latn` is Kazakh in the Latin script, `mixed` two at once.
Lang = Literal["en", "ru", "kk", "kk-latn", "zh", "mixed"]
LANGS: Final[tuple[Lang, ...]] = ("en", "ru", "kk", "kk-latn", "zh", "mixed")
# A search that splits text on spaces cannot find these by their own words.
UNSPACED: Final[frozenset[Lang]] = frozenset({"zh"})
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
    lang: Lang
    # The heading the answer is under, for a page long enough to have several.
    section: str | None = None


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
        "runbook",
        "Incident runbook",
        "## Declaring an incident\n\nAnyone may declare one in #incidents with a one-line summary. "
        "Severity one means customers cannot sign in or lose data.\n\n"
        "## Roles\n\nThe commander decides and does not debug. The scribe keeps the timeline. "
        "Engineers work in one call.\n\n"
        "## Communication\n\nThe support lead writes to customers every thirty minutes on the "
        "status page. Nobody else answers customers during the outage.\n\n"
        "## Postmortem\n\nA blameless postmortem is written within five working days and read "
        "aloud at the Monday meeting.",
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
    Page(
        "onboarding",
        "Онбординг нового сотрудника",
        "## Первый день\n\nНоутбук и пропуск выдаёт офис-менеджер. Наставник показывает "
        "репозитории и знакомит с командой.\n\n"
        "## Доступы\n\nGitHub, Jira и VPN открывает тимлид по заявке в канале #access. "
        "Доступ к продакшену даётся после испытательного срока.\n\n"
        "## Первая задача\n\nВ первую неделю новичок берёт небольшой баг с меткой good-first и "
        "доводит его до релиза вместе с наставником.",
    ),
    Page(
        "vacation",
        "Еңбек демалысы",
        "Жылына 24 жұмыс күні еңбек демалысы беріледі. Өтінішті екі апта бұрын жетекшіге жіберу "
        "керек. Ауырып қалсаңыз, сол күні таңертең командаға хабарлаңыз.",
    ),
    Page(
        "security",
        "Қауіпсіздік ережелері",
        "Құпиясөздерді чатқа жазбаңыз. Кілттер тек құпия қоймасында сақталады. Ноутбук жоғалса, "
        "бір сағат ішінде әкімшіге хабарлаңыз.",
    ),
    # Four pages that differ in little but a name: a search by meaning cannot tell them apart,
    # and the name in the question can.
    Page(
        "plrl142",
        "PLRL-142 Sign-in fails",
        "Customers cannot sign in after the token service restart. Error E4012 in the logs. "
        "Fixed by raising the pool size of the token service.",
    ),
    Page(
        "plrl124",
        "PLRL-124 Sign-in fails",
        "Customers cannot sign in after the cache service restart. Error E4021 in the logs. "
        "Fixed by raising the pool size of the cache service.",
    ),
    Page(
        "plrl214",
        "PLRL-214 Sign-in is slow",
        "Customers sign in slowly after the token service restart. Error E4102 in the logs. "
        "Fixed by warming the pool of the token service.",
    ),
    Page(
        "plrl241",
        "PLRL-241 Sign-out fails",
        "Customers cannot sign out after the token service restart. Error E4120 in the logs. "
        "Fixed by raising the pool size of the session service.",
    ),
    Page(
        "review",
        "代码评审规范",
        "每个合并请求至少需要一位同事批准。评审应在一个工作日内完成。超过四百行的改动要拆分成多个合并请求。",
    ),
)

QUESTIONS: Final = (
    # The page's own words.
    Question("refresh token rotated", "auth", "exact", "en"),
    Question("make promote production", "deploy", "exact", "en"),
    Question("on call shift swap", "oncall", "exact", "en"),
    Question("ruff line length", "style", "exact", "en"),
    Question("invoice retried Stripe", "billing", "exact", "en"),
    Question("alembic backwards compatible", "db", "exact", "en"),
    Question("blameless postmortem five working days", "runbook", "exact", "en", "Postmortem"),
    Question("релиз по четвергам", "release", "exact", "ru"),
    Question("возврат денег", "support", "exact", "ru"),
    Question("тестовое задание кандидату", "hiring", "exact", "ru"),
    Question("небольшой баг с меткой good-first", "onboarding", "exact", "ru", "Первая задача"),
    Question("еңбек демалысы өтінішті жетекшіге", "vacation", "exact", "kk"),
    Question("құпиясөздерді чатқа жазбаңыз", "security", "exact", "kk"),
    Question("合并请求 批准", "review", "exact", "zh"),
    Question("评审 一个工作日", "review", "exact", "zh"),
    Question("PLRL-142", "plrl142", "exact", "en"),
    Question("PLRL-124 what was the fix", "plrl124", "exact", "en"),
    Question("error E4102", "plrl214", "exact", "en"),
    Question("что было в PLRL-241", "plrl241", "exact", "mixed"),
    Question("ошибка E4021 в логах", "plrl124", "exact", "mixed"),
    # The same thing in other words, in the page's language.
    Question("how long does a login last", "auth", "paraphrase", "en"),
    Question("ship a new version to prod", "deploy", "paraphrase", "en"),
    Question("who gets woken up when the service is down", "oncall", "paraphrase", "en"),
    Question("what happens when a card payment is declined", "billing", "paraphrase", "en"),
    Question("removing a field from a table safely", "db", "paraphrase", "en"),
    Question(
        "who talks to clients while the site is down",
        "runbook",
        "paraphrase",
        "en",
        "Communication",
    ),
    Question("когда выкатываем новую версию", "release", "paraphrase", "ru"),
    Question("как быстро нужно реагировать на тикет", "support", "paraphrase", "ru"),
    Question("как проходит собеседование", "hiring", "paraphrase", "ru"),
    Question(
        "кто открывает новичку репозиторий и впн", "onboarding", "paraphrase", "ru", "Доступы"
    ),
    Question("науқастанып қалсам кімге айтамын", "vacation", "paraphrase", "kk"),
    Question("компьютерімді ұрлап кетті, не істеймін", "security", "paraphrase", "kk"),
    Question("代码审查多久要做完", "review", "paraphrase", "zh"),
    # Asked in another language or script than the page.
    Question("сколько живёт токен доступа", "auth", "translated", "ru"),
    Question("как откатить выкладку", "deploy", "translated", "ru"),
    Question("миграции базы данных", "db", "translated", "ru"),
    Question("сколько дней отпуска в году", "vacation", "translated", "ru"),
    Question("сколько строк максимум в одном пул-реквесте", "review", "translated", "ru"),
    Question("release day and who writes the changelog", "release", "translated", "en"),
    Question("refund policy", "support", "translated", "en"),
    Question("interview steps for engineers", "hiring", "translated", "en"),
    Question("what to do if a laptop is lost", "security", "translated", "en"),
    Question("how many approvals does a pull request need", "review", "translated", "en"),
    Question("токен қанша уақыт жарамды", "auth", "translated", "kk"),
    Question("релиз қай күні шығады", "release", "translated", "kk"),
    Question(
        "жаңа қызметкерге қандай рұқсаттар беріледі", "onboarding", "translated", "kk", "Доступы"
    ),
    Question("enbek demalysy qansha kun", "vacation", "translated", "kk-latn"),
    Question("qupiasozderdi qaida saqtaimyz", "security", "translated", "kk-latn"),
    Question("发布是星期几", "release", "translated", "zh"),
    Question("访问令牌多久过期", "auth", "translated", "zh"),
    Question("production-ға deploy қалай жасаймыз", "deploy", "translated", "mixed"),
    Question("как сделать rollback после релиза", "deploy", "translated", "mixed"),
)

# Finds the pages for a question, best first: each a page's key, or `key#Section heading` from a
# search that knows where in the page it matched.
Search = Callable[[str], Sequence[str]]


@dataclass(frozen=True, slots=True)
class Score:
    group: str
    asked: int
    first: int
    found: int
    reciprocal: float
    # Of the questions that name a section: how many, and how many got that section in the top.
    sections_asked: int = 0
    sections_found: int = 0

    @property
    def recall_at_1(self) -> float:
        return self.first / self.asked if self.asked else 0.0

    @property
    def recall(self) -> float:
        return self.found / self.asked if self.asked else 0.0

    @property
    def mrr(self) -> float:
        return self.reciprocal / self.asked if self.asked else 0.0


def _score(group: str, search: Search, questions: Sequence[Question]) -> Score:
    first = found = sections_asked = sections_found = 0
    reciprocal = 0.0
    for question in questions:
        hits = list(search(question.asked))[:TOP]
        pages = [hit.split("#", 1)[0] for hit in hits]
        if question.page in pages:
            place = pages.index(question.page) + 1
            found += 1
            first += place == 1
            reciprocal += 1 / place
        if question.section is not None:
            sections_asked += 1
            sections_found += f"{question.page}#{question.section}" in hits
    return Score(group, len(questions), first, found, reciprocal, sections_asked, sections_found)


def measure(search: Search, questions: Sequence[Question] = QUESTIONS) -> tuple[Score, ...]:
    """Each kind's share of questions answered by the first page, by one of the first `TOP`, and
    the mean of 1/place of the right page (0 when it is not among them)."""
    return tuple(
        _score(kind, search, [question for question in questions if question.kind == kind])
        for kind in KINDS
    )


def measure_by_language(
    search: Search, questions: Sequence[Question] = QUESTIONS
) -> tuple[Score, ...]:
    """The same counts by the language the question is asked in."""
    return tuple(
        _score(lang, search, [question for question in questions if question.lang == lang])
        for lang in LANGS
    )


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
        return [
            keys[hit["entry"]["id"]] + (f"#{hit['section']}" if hit.get("section") else "")
            for hit in reply.json()["items"]
        ]

    return search


def report(title: str, scores: Sequence[Score]) -> str:
    lines = [f"{title:<12}{'asked':>6}{'first':>8}{'top ' + str(TOP):>8}{'MRR':>8}{'section':>9}"]
    for score in scores:
        section = f"{score.sections_found}/{score.sections_asked}" if score.sections_asked else "-"
        lines.append(
            f"{score.group:<12}{score.asked:>6}{score.recall_at_1:>8.0%}{score.recall:>8.0%}"
            f"{score.mrr:>8.2f}{section:>9}"
        )
    return "\n".join(lines)


def missed_exact(search: Search, questions: Sequence[Question] = QUESTIONS) -> list[Question]:
    """The questions in a page's own words that did not find it, apart from unspaced languages."""
    return [
        question
        for question in questions
        if question.kind == "exact"
        and question.lang not in UNSPACED
        and question.page
        not in [hit.split("#", 1)[0] for hit in list(search(question.asked))[:TOP]]
    ]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="How well context search finds the page")
    parser.add_argument("--check", action="store_true", help="fail when an exact query misses")
    args = parser.parse_args(argv)
    search = fake_hub_search()
    print(report("kind", measure(search)))
    print()
    print(report("asked in", measure_by_language(search)))
    if args.check and (missed := missed_exact(search)):
        print()
        for question in missed:
            print(f"exact question did not find `{question.page}`: {question.asked}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
