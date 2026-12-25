from typing import Final

from plural.protocol.events import (
    AccessRequested,
    AccessResolved,
    AdmissionChanged,
    AgentChanged,
    AgentsChanged,
    ApprovalRequested,
    ApprovalResolved,
    ApproverChanged,
    AttachmentAdded,
    BackgroundChanged,
    BoardCleared,
    BoardErased,
    BoardMoved,
    BoardOpened,
    BoardStroked,
    BriefingImported,
    BriefingRequested,
    BriefingResolved,
    BriefingSharingChanged,
    ChatModeChanged,
    ChatPosted,
    ContextCompacted,
    ContextUsage,
    DelegationAccepted,
    DelegationFinished,
    DelegationRequested,
    EventRecord,
    GuestAgentChanged,
    HelperChanged,
    HostHandedOver,
    HostHandoverAccepted,
    HostHandoverEnded,
    HostHandoverOffered,
    JoinRequested,
    JoinResolved,
    McpChanged,
    MessageEnded,
    ParticipantJoined,
    ParticipantLeft,
    ParticipantRevoked,
    ParticipantRoleChanged,
    ParticipantSealed,
    PeerAsked,
    PeerResolved,
    PermissionModeChanged,
    PluginLineSet,
    PluginsChanged,
    PolicyRuleAdded,
    PolicyRuleRemoved,
    PreviewChanged,
    PromptAccepted,
    PromptDequeued,
    PromptModeChanged,
    ProposalApproved,
    ProposalCreated,
    ProposalRejected,
    QuestionAnswered,
    QuestionAsked,
    RunEnded,
    RunStarted,
    SkillsChanged,
    StepsChanged,
    ToolEnded,
    ToolsLoaded,
    ToolStarted,
    TrustedChanged,
    UsageRecorded,
)
from plural.protocol.models import (
    BOARD_STROKES_LIMIT,
    BOARD_TOTAL_POINTS,
    HOST_PARTICIPANT_ID,
    AdmissionMode,
    BoardStroke,
    BriefingSharing,
    ChatEntry,
    DelegationStatus,
    DequeueReason,
    EntryKind,
    HandoverView,
    Participant,
    PluginLine,
    PluginStatus,
    QueuedPrompt,
    Role,
    RunView,
    SessionState,
    TranscriptEntry,
    UsageLine,
)

TRANSCRIPT_LIMIT: Final = 200
CHAT_LIMIT: Final = 200
IMPORTS_KEPT: Final = 10
OUTPUT_PREVIEW_CHARS: Final = 2000


def _within_budget(strokes: tuple[BoardStroke, ...]) -> tuple[BoardStroke, ...]:
    total = sum(len(stroke.points) for stroke in strokes)
    start = 0
    while total > BOARD_TOTAL_POINTS and start < len(strokes) - 1:
        total -= len(strokes[start].points)
        start += 1
    return strokes[start:]


def reduce(state: SessionState, record: EventRecord) -> SessionState:
    return _apply(state, record).model_copy(update={"last_seq": record.seq})


def _apply(state: SessionState, record: EventRecord) -> SessionState:
    event = record.event
    match event:
        case ParticipantJoined(participant=participant):
            return state.model_copy(
                update={"participants": {**state.participants, participant.id: participant}}
            )
        case ParticipantLeft(participant_id=participant_id):
            left = _patch_participant(state, participant_id, {"connected": False})
            # Someone who left cannot run a task, so they stop lending their agent.
            left = left.model_copy(
                update={
                    "helpers": _without(left.helpers, participant_id),
                    # Trust lasts while they are here; back again, the host gives it anew.
                    "trusted": _kept(left.trusted, participant_id, False),
                    # An ask from a session that went away has no one to answer.
                    "peer_requests": {
                        key: ask
                        for key, ask in left.peer_requests.items()
                        if ask.participant_id != participant_id
                    },
                }
            )
            return _without_briefings(left, participant_id)
        case ParticipantSealed(participant_id=participant_id, sealed=sealed):
            return _patch_participant(state, participant_id, {"sealed": sealed})
        case ParticipantRoleChanged(participant_id=participant_id, role=role):
            patched = _patch_participant(state, participant_id, {"role": role})
            return patched.model_copy(
                update={
                    "access_requests": _without(patched.access_requests, participant_id),
                    "approvers": patched.approvers
                    if role is Role.PARTICIPANT
                    else _kept_approvers(patched, participant_id, False),
                    "trusted": patched.trusted
                    if role is Role.PARTICIPANT
                    else _kept(patched.trusted, participant_id, False),
                }
            )
        case ParticipantRevoked(participant_id=participant_id):
            gone = state.participants.get(participant_id)
            return state.model_copy(
                update={
                    "participants": _without(state.participants, participant_id),
                    "departed": {**state.departed, participant_id: gone.name}
                    if gone
                    else state.departed,
                    "approvers": _kept_approvers(state, participant_id, False),
                    "trusted": _kept(state.trusted, participant_id, False),
                    "access_requests": _without(state.access_requests, participant_id),
                    "briefing_requests": {
                        key: ask
                        for key, ask in state.briefing_requests.items()
                        if ask.participant_id != participant_id
                    },
                }
            )
        case GuestAgentChanged(mode=mode):
            return state.model_copy(update={"guest_agent": mode})
        case PeerAsked(request=request):
            return state.model_copy(
                update={"peer_requests": {**state.peer_requests, request.id: request}}
            )
        case PeerResolved(request_id=request_id):
            return state.model_copy(
                update={"peer_requests": _without(state.peer_requests, request_id)}
            )
        case QuestionAsked(question=question):
            return state.model_copy(
                update={"questions": {**state.questions, question.id: question}}
            )
        case QuestionAnswered(question_id=question_id):
            return state.model_copy(update={"questions": _without(state.questions, question_id)})
        case HelperChanged(participant_id=participant_id, helper=helper):
            helpers = _without(state.helpers, participant_id)
            return state.model_copy(
                update={
                    "helpers": helpers if helper is None else {**helpers, participant_id: helper}
                }
            )
        case DelegationRequested(delegation=delegation):
            return state.model_copy(
                update={"delegations": {**state.delegations, delegation.id: delegation}}
            )
        case DelegationAccepted(delegation_id=delegation_id):
            found = state.delegations.get(delegation_id)
            if found is None:
                return state
            working = found.model_copy(update={"status": DelegationStatus.WORKING})
            return state.model_copy(
                update={"delegations": {**state.delegations, delegation_id: working}}
            )
        case DelegationFinished(delegation_id=delegation_id):
            return state.model_copy(
                update={"delegations": _without(state.delegations, delegation_id)}
            )
        case BriefingRequested(request=request):
            return state.model_copy(
                update={"briefing_requests": {**state.briefing_requests, request.id: request}}
            )
        case BriefingResolved(request_id=request_id):
            return state.model_copy(
                update={"briefing_requests": _without(state.briefing_requests, request_id)}
            )
        case BriefingSharingChanged(mode=mode):
            return state.model_copy(update={"briefing_sharing": mode})
        case BriefingImported(item=item):
            return state.model_copy(
                update={"briefings_imported": (*state.briefings_imported, item)[-IMPORTS_KEPT:]}
            )
        case AccessRequested(request=request):
            return state.model_copy(
                update={
                    "access_requests": {**state.access_requests, request.participant_id: request}
                }
            )
        case AccessResolved(participant_id=participant_id):
            return state.model_copy(
                update={"access_requests": _without(state.access_requests, participant_id)}
            )
        case AdmissionChanged(mode=mode):
            return state.model_copy(update={"admission": mode})
        case JoinRequested(request=request):
            return state.model_copy(
                update={"join_requests": {**state.join_requests, request.id: request}}
            )
        case JoinResolved(request_id=request_id):
            return state.model_copy(
                update={"join_requests": _without(state.join_requests, request_id)}
            )
        case AgentChanged(agent=agent, fast=fast):
            return state.model_copy(update={"agent": agent, "fast_agent": fast})
        case PromptModeChanged(mode=mode):
            return state.model_copy(update={"prompt_mode": mode})
        case HostHandoverOffered(participant_id=participant_id, name=name):
            return state.model_copy(
                update={"handover": HandoverView(participant_id=participant_id, name=name)}
            )
        case HostHandoverAccepted():
            if state.handover is None:
                return state
            return state.model_copy(
                update={"handover": state.handover.model_copy(update={"accepted": True})}
            )
        case HostHandoverEnded():
            return state.model_copy(update={"handover": None})
        case HostHandedOver():
            return _handed_over(state, event)
        case TrustedChanged(participant_id=participant_id, enabled=enabled):
            return state.model_copy(
                update={"trusted": _kept(state.trusted, participant_id, enabled)}
            )
        case ApproverChanged(participant_id=participant_id, enabled=enabled):
            return state.model_copy(
                update={"approvers": _kept_approvers(state, participant_id, enabled)}
            )
        case PermissionModeChanged(mode=mode):
            return state.model_copy(update={"permission_mode": mode})
        case ChatModeChanged(mode=mode):
            return state.model_copy(update={"chat_mode": mode})
        case AgentsChanged(agents=agents):
            return state.model_copy(update={"agents": agents})
        case UsageRecorded(lines=lines):
            return state.model_copy(update={"usage": _add_usage(state.usage, lines)})
        case BackgroundChanged(commands=commands):
            return state.model_copy(update={"background": commands})
        case StepsChanged(steps=steps):
            return state.model_copy(update={"steps": steps})
        case McpChanged(servers=servers):
            return state.model_copy(update={"mcp": servers})
        case ContextUsage(context=context):
            return state.model_copy(update={"context": context})
        case SkillsChanged(skills=skills):
            return state.model_copy(update={"skills": skills})
        case ToolsLoaded(tools=tools):
            loaded = tuple(dict.fromkeys((*state.loaded_tools, *tools)))
            return state.model_copy(update={"loaded_tools": loaded})
        case PluginsChanged(plugins=plugins, commands=commands):
            loaded = {view.name for view in plugins if view.status is PluginStatus.LOADED}
            lines = tuple(line for line in state.plugin_lines if line.plugin in loaded)
            return state.model_copy(
                update={"plugins": plugins, "commands": commands, "plugin_lines": lines}
            )
        case PluginLineSet(plugin=plugin, text=text):
            kept = tuple(line for line in state.plugin_lines if line.plugin != plugin)
            lines = (*kept, PluginLine(plugin=plugin, text=text)) if text else kept
            return state.model_copy(update={"plugin_lines": lines})
        case ProposalCreated(proposal=proposal):
            return state.model_copy(
                update={"proposals": {**state.proposals, proposal.id: proposal}}
            )
        case ProposalApproved(proposal_id=proposal_id) | ProposalRejected(proposal_id=proposal_id):
            return state.model_copy(update={"proposals": _without(state.proposals, proposal_id)})
        case PromptAccepted():
            entry = TranscriptEntry(
                id=event.prompt_id,
                kind=EntryKind.PROMPT,
                author_id=event.author_id,
                text=event.text,
                via=event.via,
                display=event.display,
                attachments=event.attachments,
            )
            queued = state.run is not None
            if queued:
                state = state.model_copy(
                    update={
                        "queue": (
                            *state.queue,
                            QueuedPrompt(
                                prompt_id=event.prompt_id,
                                author_id=event.author_id,
                                text=event.text,
                                delivery=event.delivery,
                            ),
                        )
                    }
                )
            return _append(state, entry)
        case ChatPosted():
            entry = ChatEntry(
                id=event.message_id,
                author_id=event.author_id,
                text=event.text,
                ts=record.ts,
                to=event.to,
                mentions=event.mentions,
                agent_sees=event.agent_sees,
            )
            return state.model_copy(update={"chat": (*state.chat, entry)[-CHAT_LIMIT:]})
        case PreviewChanged(preview=preview):
            return state.model_copy(update={"preview": preview})
        case BoardOpened(open=open_):
            return state.model_copy(
                update={"board": state.board.model_copy(update={"open": open_})}
            )
        case BoardStroked(stroke=stroke):
            strokes = _within_budget((*state.board.strokes, stroke)[-BOARD_STROKES_LIMIT:])
            return state.model_copy(
                update={"board": state.board.model_copy(update={"strokes": strokes})}
            )
        case BoardMoved(stroke_id=stroke_id, points=points):
            strokes = tuple(
                stroke.model_copy(update={"points": points}) if stroke.id == stroke_id else stroke
                for stroke in state.board.strokes
            )
            return state.model_copy(
                update={"board": state.board.model_copy(update={"strokes": strokes})}
            )
        case BoardErased(stroke_id=stroke_id):
            strokes = tuple(stroke for stroke in state.board.strokes if stroke.id != stroke_id)
            return state.model_copy(
                update={"board": state.board.model_copy(update={"strokes": strokes})}
            )
        case BoardCleared(author_id=author_id):
            kept = (
                ()
                if author_id is None
                else tuple(s for s in state.board.strokes if s.author_id != author_id)
            )
            return state.model_copy(
                update={"board": state.board.model_copy(update={"strokes": kept})}
            )
        case PromptDequeued(prompt_id=prompt_id, reason=reason):
            if not any(queued.prompt_id == prompt_id for queued in state.queue):
                return state
            kept = tuple(entry for entry in state.queue if entry.prompt_id != prompt_id)
            # A queued prompt joins the conversation when the agent takes it, after what the
            # agent did meanwhile; one that never reached it leaves no trace there.
            entry = next((item for item in state.transcript if item.id == prompt_id), None)
            others = tuple(item for item in state.transcript if item.id != prompt_id)
            transcript = (
                (*others, entry)
                if reason is DequeueReason.DELIVERED and entry is not None
                else others
            )
            return state.model_copy(update={"queue": kept, "transcript": transcript})
        case RunStarted():
            run = RunView(id=event.run_id, prompt_id=event.prompt_id, provenance=event.provenance)
            return state.model_copy(update={"run": run})
        case RunEnded():
            return state.model_copy(update={"run": None})
        case MessageEnded(message_id=message_id, text=text):
            return _append(
                state, TranscriptEntry(id=message_id, kind=EntryKind.ASSISTANT, text=text)
            )
        case ContextCompacted(summary=summary, tokens_before=tokens_before):
            entry = TranscriptEntry(
                id=record.id,
                kind=EntryKind.COMPACTION,
                text=f"context compacted ({tokens_before} tokens summarized)",
            )
            return _append(state.model_copy(update={"summary": summary}), entry)
        case ToolStarted(call=call):
            return _append(state, TranscriptEntry(id=call.id, kind=EntryKind.TOOL, tool=call))
        case ToolEnded(call_id=call_id, ok=ok, output=output):
            finished = {"ok": ok, "output": output_preview(output)}
            transcript = tuple(
                entry.model_copy(update=finished) if entry.id == call_id else entry
                for entry in state.transcript
            )
            return state.model_copy(update={"transcript": transcript})
        case ApprovalRequested(approval=approval):
            return state.model_copy(
                update={"approvals": {**state.approvals, approval.id: approval}}
            )
        case ApprovalResolved(approval_id=approval_id):
            return state.model_copy(update={"approvals": _without(state.approvals, approval_id)})
        case PolicyRuleAdded(rule=rule):
            return state.model_copy(update={"policy": (*state.policy, rule)})
        case PolicyRuleRemoved(rule_id=rule_id):
            kept = tuple(rule for rule in state.policy if rule.id != rule_id)
            return state.model_copy(update={"policy": kept})
        case AttachmentAdded(attachment=attachment):
            return state.model_copy(
                update={"attachments": {**state.attachments, attachment.id: attachment}}
            )
        case _:
            return state


def _patch_participant(
    state: SessionState, participant_id: str, changes: dict[str, object]
) -> SessionState:
    participant = state.participants.get(participant_id)
    if participant is None:
        return state
    patched = participant.model_copy(update=changes)
    return state.model_copy(
        update={"participants": {**state.participants, participant_id: patched}}
    )


def _append(state: SessionState, entry: TranscriptEntry) -> SessionState:
    return state.model_copy(update={"transcript": (*state.transcript, entry)[-TRANSCRIPT_LIMIT:]})


def _without_briefings(state: SessionState, participant_id: str) -> SessionState:
    kept = {
        key: ask
        for key, ask in state.briefing_requests.items()
        if ask.participant_id != participant_id
    }
    return (
        state
        if len(kept) == len(state.briefing_requests)
        else state.model_copy(update={"briefing_requests": kept})
    )


def _handed_over(state: SessionState, event: HostHandedOver) -> SessionState:
    """The seat `p_host` passes to the participant who took it; its old holder is a participant.

    Everything either of them wrote stays theirs: entries by `p_host` are now the old host's, and
    entries by the successor, written as a participant, are now the host's."""
    seat, took = HOST_PARTICIPANT_ID, event.participant_id
    moved = {seat: event.former_host_id, took: seat}

    def own(person: str) -> str:
        return moved.get(person, person)

    people = {
        key: person
        for key, person in state.participants.items()
        if key not in {seat, took, event.former_host_id}
    }
    people[event.former_host_id] = Participant(
        id=event.former_host_id, name=event.former_host_name, role=Role.PARTICIPANT
    )
    people[seat] = Participant(id=seat, name=event.name, role=Role.HOST)
    return state.model_copy(
        update={
            "participants": people,
            "handover": None,
            "handovers": state.handovers + 1,
            # Whom a host trusts with approvals, who may walk in and who gets a briefing are its own
            # choice, about its own computer: none of them moves with the seat.
            "approvers": (),
            "trusted": (),
            "admission": AdmissionMode.APPROVE,
            "briefing_sharing": BriefingSharing.ASK,
            "access_requests": _without(state.access_requests, took),
            "briefing_requests": {
                key: ask
                for key, ask in state.briefing_requests.items()
                if ask.participant_id not in {seat, took}
            },
            "transcript": tuple(
                entry
                if entry.author_id is None
                else entry.model_copy(update={"author_id": own(entry.author_id)})
                for entry in state.transcript
            ),
            "chat": tuple(
                entry.model_copy(
                    update={
                        "author_id": own(entry.author_id),
                        "to": None if entry.to is None else own(entry.to),
                        "mentions": tuple(own(person) for person in entry.mentions),
                    }
                )
                for entry in state.chat
            ),
            "proposals": {
                key: proposal.model_copy(update={"author_id": own(proposal.author_id)})
                for key, proposal in state.proposals.items()
            },
            "attachments": {
                key: meta.model_copy(update={"owner_id": own(meta.owner_id)})
                for key, meta in state.attachments.items()
            },
            "board": state.board.model_copy(
                update={
                    "strokes": tuple(
                        stroke.model_copy(update={"author_id": own(stroke.author_id)})
                        for stroke in state.board.strokes
                    )
                }
            ),
        }
    )


def _kept(people: tuple[str, ...], participant_id: str, keep: bool) -> tuple[str, ...]:
    others = tuple(person for person in people if person != participant_id)
    return (*others, participant_id) if keep else others


def _kept_approvers(state: SessionState, participant_id: str, approves: bool) -> tuple[str, ...]:
    others = tuple(person for person in state.approvers if person != participant_id)
    return (*others, participant_id) if approves else others


def _without[V](mapping: dict[str, V], key: str) -> dict[str, V]:
    return {k: v for k, v in mapping.items() if k != key}


def _add_usage(total: tuple[UsageLine, ...], lines: tuple[UsageLine, ...]) -> tuple[UsageLine, ...]:
    merged = {(line.role, line.model, line.agent): line for line in total}
    for line in lines:
        key = (line.role, line.model, line.agent)
        previous = merged.get(key)
        merged[key] = (
            line
            if previous is None
            else previous.model_copy(
                update={"uses": previous.uses + line.uses, "usage": previous.usage + line.usage}
            )
        )
    return tuple(merged.values())


def output_preview(output: str, limit: int = OUTPUT_PREVIEW_CHARS) -> str:
    """The start of a tool's output, and its closing "[...]" signature line when it has one:
    clients read who answered (a sub-agent, a teammate) and how much it did from that line."""
    if len(output) <= limit:
        return output
    at = output.rfind("\n\n[")
    tail = (
        output[at:] if at >= 0 and len(output) - at <= 300 and output.rstrip().endswith("]") else ""
    )
    return output[: limit - len(tail)] + tail
