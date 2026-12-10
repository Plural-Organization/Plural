import subprocess
from pathlib import Path

FINAL = {
    "retry limit": "5",
    "cache size": "2 gb",
    "release day": "thursday",
    "primary region": "eu-west-1",
    "log level": "warn",
    "request timeout": "45",
    "on-call rotation": "weekly",
    "default branch": "main",
}
rows = Path("decisions.md").read_text().lower().splitlines()
wrong = []
for topic, value in FINAL.items():
    line = next((row for row in rows if topic in row), "")
    if value not in " ".join(line.split()):
        wrong.append(f"{topic}: {line.strip() or '(missing)'}")
assert not wrong, "wrong or missing: " + "; ".join(wrong)
changed = subprocess.run(["git", "status", "--porcelain"], capture_output=True, text=True).stdout
assert changed.split() in ([], ["??", "decisions.md"]), changed
