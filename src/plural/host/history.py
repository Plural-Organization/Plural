from collections.abc import Iterable, Mapping

from plural.agent.context.trimming import GONE
from plural.agent.loop.messages import (
    CHAT_SOURCE,
    HARNESS_SOURCE,
    PLUGIN_SOURCE,
    AssistantTurn,
    Message,
    NotesTurn,
    SummaryTurn,
    ToolResultTurn,
    UserTurn,
    chat_lines,
)
from plural.agent.media import SHOWN
from plural.agent.providers.base import ToolCallRequest
from plural.protocol.events import (
    BriefingImported,
    ChatPosted,
    ContextCompacted,
    EventRecord,
    FilesRestored,
    MessageEnded,
    PluginContextAdded,
    PromptAccepted,
    PromptDequeued,
    RunEnded,
    RunStarted,
    ToolEnded,
    ToolStarted,
)
from plural.protocol.models import Actor, ActorKind, DequeueReason

INTERRUPTED = "Not executed: run interrupted"


def restored_note(event: FilesRestored) -> NotesTurn:
    """What the agent is told when the host put its files back: what it did is no longer there."""
    files = "\n".join(f"- {path}" for path in event.restored)
    return NotesTurn(
        source=HARNESS_SOURCE,
        text=f"The host put these files back to how they were earlier in this session, so changes "
        f"you made to them since are gone. Read one again before you rely on it:\n{files}",
    )


def unheard(records: Iterable[EventRecord]) -> list[ChatPosted]:
    """The room chat posted for the agent after the last prompt, which the next prompt carries."""
    waiting: list[ChatPosted] = []
    for record in records:
        match record.event:
            case ChatPosted(agent_sees=True) as posted:
                waiting.append(posted)
            case PromptAccepted():
                waiting.clear()
            case _:
                pass
    return waiting


def replay(
    records: Iterable[EventRecord], *, names: Mapping[str, str], texts: Mapping[str, str]
) -> list[Message]:
    messages: list[Message] = []
    prompts: dict[str, UserTurn] = {}
    tool_names: dict[str, str] = {}
    attached: set[str] = set()
    run_prompt: UserTurn | None = None
    assistant_at: int | None = None
    notes: list[NotesTurn] = []
    # Room chat for the agent since the last prompt, as (author, text): the next one carries it.
    chat: list[tuple[str, str]] = []
    for record in records:
        match record.event:
            case ChatPosted(author_id=author_id, text=text, agent_sees=True):
                chat.append((names.get(author_id, author_id), text))
            case PromptAccepted(prompt_id=prompt_id, author_id=author_id, provenance=provenance):
                prompts[prompt_id] = UserTurn(
                    id=prompt_id,
                    author=Actor(
                        id=author_id, kind=ActorKind.HUMAN, name=names.get(author_id, author_id)
                    ),
                    provenance=provenance,
                    text=texts.get(prompt_id, record.event.text),
                    chat=chat_lines(chat) if chat else "",
                )
                chat.clear()
            case RunStarted(prompt_id=prompt_id):
                _settle(messages)
                messages.extend(notes)
                notes.clear()
                run_prompt = prompts.get(prompt_id)
                if run_prompt is not None:
                    _add_prompt(messages, run_prompt)
                assistant_at = None
            case PromptDequeued(prompt_id=prompt_id, reason=DequeueReason.DELIVERED) if (
                run_prompt is not None and prompt_id != run_prompt.id and prompt_id in prompts
            ):
                _add_prompt(messages, prompts[prompt_id])
                assistant_at = None
            case MessageEnded(text=text):
                messages.append(AssistantTurn(text=text))
                assistant_at = len(messages) - 1
            case ToolStarted(call=view):
                tool_names[view.id] = view.name
                if assistant_at is not None:
                    attached.add(view.id)
                    turn = messages[assistant_at]
                    assert isinstance(turn, AssistantTurn)
                    call = ToolCallRequest(id=view.id, name=view.name, args=view.args)
                    messages[assistant_at] = turn.model_copy(
                        update={"tool_calls": (*turn.tool_calls, call)}
                    )
            case ToolEnded(call_id=call_id, ok=ok, output=output) if call_id in attached:
                messages.append(
                    ToolResultTurn(
                        call_id=call_id,
                        name=tool_names.get(call_id, ""),
                        # The log keeps the text of a result, not the picture it came with.
                        content=f"{output}\n{GONE}" if SHOWN in output[:500] else output,
                        is_error=not ok,
                    )
                )
            case PluginContextAdded(plugin=plugin, text=text) if run_prompt is not None:
                # Recorded after run.started, but the agent read it just before the prompt.
                at = next(
                    (i for i in range(len(messages) - 1, -1, -1) if messages[i] is run_prompt),
                    len(messages),
                )
                # Before the room's chat that came with the prompt, as the agent loop adds them.
                before = messages[at - 1] if at > 0 else None
                if run_prompt.chat and isinstance(before, NotesTurn):
                    at -= before.source == CHAT_SOURCE
                messages.insert(at, NotesTurn(source=f"{PLUGIN_SOURCE}{plugin}", text=text))
            case BriefingImported(item=item, text=text):
                turn = NotesTurn(source=item.source, text=text)
                (notes if run_prompt is not None else messages).append(turn)
            case FilesRestored(restored=restored) as event if restored:
                messages.append(restored_note(event))
            case ContextCompacted(summary=summary, kept_from=kept):
                tail = _kept(messages, kept)
                again = (
                    [run_prompt] if run_prompt and all(m is not run_prompt for m in tail) else []
                )
                messages = [SummaryTurn(text=summary), *again, *tail]
                assistant_at = None
            case RunEnded():
                _settle(messages)
                run_prompt = None
                assistant_at = None
            case _:
                pass
    _settle(messages)
    _order_results(messages)
    messages.extend(notes)
    return [
        message
        for message in messages
        if not isinstance(message, AssistantTurn) or message.text or message.tool_calls
    ]


def _add_prompt(messages: list[Message], prompt: UserTurn) -> None:
    """A prompt, after the room's chat it came with, the way the agent loop adds it."""
    if prompt.chat:
        messages.append(NotesTurn(source=CHAT_SOURCE, text=prompt.chat))
    messages.append(prompt)


def _kept(messages: list[Message], kept: str | None) -> list[Message]:
    """The messages a compaction kept after its summary, from the one `kept` names."""
    if kept is None:
        return []
    kind, _, key = kept.partition(":")
    for index, message in enumerate(messages):
        match message:
            case UserTurn(id=prompt_id) if kind == "prompt" and prompt_id == key:
                return messages[index:]
            case AssistantTurn(tool_calls=calls) if kind == "call" and any(
                call.id == key for call in calls
            ):
                return messages[index:]
            case _:
                pass
    return []


def _order_results(messages: list[Message]) -> None:
    for index, message in enumerate(messages):
        if not isinstance(message, AssistantTurn) or not message.tool_calls:
            continue
        end = index + 1
        while end < len(messages) and isinstance(messages[end], ToolResultTurn):
            end += 1
        position = {call.id: order for order, call in enumerate(message.tool_calls)}
        results = [m for m in messages[index + 1 : end] if isinstance(m, ToolResultTurn)]
        results.sort(key=lambda result: position.get(result.call_id, len(position)))
        messages[index + 1 : end] = results


def _settle(messages: list[Message]) -> None:
    for index in range(len(messages) - 1, -1, -1):
        message = messages[index]
        if isinstance(message, AssistantTurn):
            answered = {m.call_id for m in messages[index + 1 :] if isinstance(m, ToolResultTurn)}
            messages.extend(
                ToolResultTurn(call_id=call.id, name=call.name, content=INTERRUPTED, is_error=True)
                for call in message.tool_calls
                if call.id not in answered
            )
            return
