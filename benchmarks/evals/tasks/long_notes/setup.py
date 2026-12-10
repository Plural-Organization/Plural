import random
from pathlib import Path

rng = random.Random(11)
WORDS = (
    "team discussed latency dashboards migration backlog review customers onboarding budget "
    "incident vendor roadmap testing staging metrics alerts quarter hiring docs feedback design "
    "sprint priorities contract support billing analytics search mobile security audit cleanup"
).split()
# What each meeting settles, in prose. Later meetings override earlier ones.
SETTLED = {
    1: [
        "After some back and forth the group agreed that clients will retry a failed call at most 3 times.",
        "Priya proposed, and nobody objected, that the shared cache be sized at 512 MB.",
    ],
    2: [
        "From now on releases go out on Tuesday, the team settled.",
        "The primary region will be eu-west-1; the move is approved.",
    ],
    3: ["Services run with the log level at info in production, it was agreed."],
    4: ["Everyone accepted a request timeout of 30 seconds for the public API."],
    5: [
        "Given the flaky upstream, the earlier retry decision was revisited: clients now retry up to 5 times.",
        "The on-call rotation becomes weekly instead of daily, effective next month.",
    ],
    6: ["The repository's default branch is renamed to main, as decided today."],
    7: ["The cache sizing from the first meeting was too small: it is raised to 2 GB."],
    8: ["To cut noise, production log level moves to warn, replacing the earlier choice."],
    9: ["Releases move from the day chosen earlier to Thursday, so support is staffed."],
    10: ["The public API's request timeout is raised to 45 seconds after the load test."],
}
# Mentions that decide nothing, to catch a reader who only searches.
TEASERS = [
    "Someone floated a retry limit of 8, but it was left for later.",
    "A cache of 4 GB came up in passing; no decision was taken.",
    "Friday releases were mentioned as a joke and dropped.",
    "us-east-2 was suggested as a primary region and rejected for latency.",
    "Debug log level was requested for one service only, which does not change the default.",
    "A 60 second timeout was asked about; the answer was no.",
]


def filler(chars: int) -> str:
    out: list[str] = []
    size = 0
    while size < chars:
        words = " ".join(rng.choice(WORDS) for _ in range(rng.randint(8, 18)))
        out.append(words.capitalize() + ".")
        size += len(out[-1]) + 1
    return " ".join(out)


Path("notes").mkdir()
for note in range(1, 11):
    paragraphs = [filler(1200) for _ in range(70)]
    extra = [*SETTLED[note], *([TEASERS[note - 1]] if note <= len(TEASERS) else [])]
    for line in extra:
        paragraphs.insert(rng.randint(5, len(paragraphs) - 5), line)
    Path(f"notes/{note:02d}.md").write_text(f"# Meeting {note}\n\n" + "\n\n".join(paragraphs) + "\n")
