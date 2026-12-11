"""What a terminal runs to sign a command line agent in: a command of the CLI's own, never the
words that tell a person what to do."""

from plural.host import tools


def test_every_agent_has_a_sign_in_a_terminal_can_run() -> None:
    for spec in tools.SPECS:
        words = spec.sign_in.split()
        assert words[0] == spec.binary, spec.id
        # Nothing a shell would read as more than plain words.
        assert all(word.replace("-", "").replace("_", "").isalnum() for word in words), spec.id


def test_a_command_is_kept_and_an_instruction_becomes_the_cli_alone() -> None:
    by_id = {spec.id: spec for spec in tools.SPECS}
    assert by_id["claude"].sign_in == "claude auth login"
    assert by_id["codex"].sign_in == "codex login"
    assert by_id["gemini"].login == "run gemini once and sign in with Google"
    assert by_id["gemini"].sign_in == "gemini"
    assert tools.sign_in_command("x", "x login; rm -rf ~") == "x"
    assert tools.sign_in_command("x", "y login") == "x"


def test_the_catalog_gives_both_the_words_and_the_command() -> None:
    listed = {item["id"]: item for item in tools.inventory()}
    assert listed["gemini"]["login"] == "run gemini once and sign in with Google"
    assert listed["gemini"]["signIn"] == "gemini"
