"""Reading the arguments of a tool call a model wrote as JSON text.

A model, a small one most of all, writes JSON that is nearly right: a comma after the last
item, a line break inside a string, `True` for `true`, a code fence round the object. Sending
the call back costs a model call and often gets the same slip again, so these few are mended
first. Only the form of whole text is mended, never a value: text that stops inside a string,
or with an object or a list still open, may have been cut short, and is left an error.
"""

import json
from typing import Final

_FENCE: Final = "```"
_WORDS: Final = {"True": "true", "False": "false", "None": "null"}
_CLOSES: Final = {"{": "}", "[": "]"}


def read_arguments(raw: str) -> object:
    """What the text holds. Raises `ValueError`, as `json.loads` does, when mending did not
    help; the error is the one for the text as the model wrote it."""
    try:
        return json.loads(raw)
    except ValueError as error:
        mended = _mend(raw)
        if mended is None:
            raise
        try:
            return json.loads(mended, strict=False)
        except ValueError:
            raise error from None


def _mend(raw: str) -> str | None:
    """The text with its slips of form put right, or None when a string in it never ends."""
    text = _unfenced(raw.strip())
    out: list[str] = []
    open_: list[str] = []
    index = 0
    while index < len(text):
        char = text[index]
        if char == '"':
            end = _string_end(text, index)
            if end is None:
                return None
            out.append(text[index : end + 1])
            index = end + 1
            continue
        if char in _CLOSES:
            open_.append(_CLOSES[char])
        elif char in "}]":
            _drop_comma(out)
            if open_ and open_[-1] == char:
                open_.pop()
        else:
            word = next((w for w in _WORDS if text.startswith(w, index)), None)
            if word is not None:
                out.append(_WORDS[word])
                index += len(word)
                continue
        out.append(char)
        index += 1
    if open_:
        # An object or a list that is never closed is never closed for the model. Text that
        # ends there may have been cut short, and what is missing cannot be known: a number
        # with more digits to come, a path that narrowed a search, the rest of a list. Not
        # every provider says that it cut an answer short, so the text alone has to decide.
        return None
    return "".join(out)


def _unfenced(text: str) -> str:
    """The text inside a code fence, when the whole of it is one."""
    if not (text.startswith(_FENCE) and text.endswith(_FENCE) and len(text) > 2 * len(_FENCE)):
        return text
    inner = text[len(_FENCE) : -len(_FENCE)]
    first, _, rest = inner.partition("\n")
    # The fence's first line names a language, unless the object starts on it.
    return (rest if rest and not first.lstrip().startswith(("{", "[")) else inner).strip()


def _string_end(text: str, start: int) -> int | None:
    """Where the string that opens at `start` closes."""
    index = start + 1
    while index < len(text):
        if text[index] == "\\":
            index += 2
            continue
        if text[index] == '"':
            return index
        index += 1
    return None


def _drop_comma(out: list[str]) -> None:
    """Take away a comma that nothing follows but space."""
    at = len(out) - 1
    while at >= 0 and out[at].isspace():
        at -= 1
    if at >= 0 and out[at] == ",":
        del out[at]
