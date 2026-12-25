import { normalizePreview } from "./preview";
import type { EventRecord, SessionState, TranscriptEntry, UsageLine } from "./protocol";

export const TRANSCRIPT_LIMIT = 200;
export const OUTPUT_PREVIEW_CHARS = 2000;
export const CHAT_LIMIT = 200;
export const IMPORTS_KEPT = 10;
export const BOARD_STROKES_LIMIT = 2000;
export const BOARD_TOTAL_POINTS = 200_000;

export function emptyState(): SessionState {
  return {
    preview: null,
    last_seq: 0,
    prompt_mode: "open",
    approvers: [],
    trusted: [],
    handover: null,
    handovers: 0,
    guest_agent: "host",
    permission_mode: "default",
    chat_mode: "all",
    participants: {},
    departed: {},
    proposals: {},
    approvals: {},
    questions: {},
    helpers: {},
    delegations: {},
    peer_requests: {},
    attachments: {},
    policy: [],
    skills: [],
    context: null,
    mcp: [],
    steps: [],
    background: [],
    usage: [],
    agents: [],
    loaded_tools: [],
    plugins: [],
    commands: [],
    plugin_lines: [],
    queue: [],
    agent: "",
    fast_agent: "",
    summary: null,
    run: null,
    transcript: [],
    chat: [],
    admission: "approve",
    join_requests: {},
    access_requests: {},
    briefing_sharing: "ask",
    briefing_requests: {},
    briefings_imported: [],
    board: { open: false, strokes: [] },
  };
}

// A host from an older release leaves out fields added since, such as chat.
export function withDefaults(state: SessionState): SessionState {
  return { ...emptyState(), ...state };
}

// Mirrors the host: all strokes together keep at most BOARD_TOTAL_POINTS numbers, the oldest go first.
function withinBudget<T extends { points: unknown[] }>(strokes: T[]): T[] {
  let total = strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);
  let start = 0;
  while (total > BOARD_TOTAL_POINTS && start < strokes.length - 1) {
    total -= strokes[start]!.points.length;
    start += 1;
  }
  return strokes.slice(start);
}

export function reduce(state: SessionState, record: EventRecord): SessionState {
  return { ...apply(state, record), last_seq: record.seq };
}

function apply(state: SessionState, record: EventRecord): SessionState {
  const event = record.event;
  switch (event.type) {
    case "participant.joined":
      return {
        ...state,
        participants: { ...state.participants, [event.participant.id]: event.participant },
      };
    case "participant.left": {
      const left = patchParticipant(state, event.participant_id, { connected: false });
      // Someone who left cannot run a task, so they stop lending their agent.
      return { ...left, helpers: without(left.helpers, event.participant_id), trusted: (left.trusted ?? []).filter((id) => id !== event.participant_id), peer_requests: withoutAsker(left.peer_requests, event.participant_id), briefing_requests: withoutAsker(left.briefing_requests, event.participant_id) };
    }
    case "participant.sealed":
      return patchParticipant(state, event.participant_id, { sealed: event.sealed });
    case "participant.role_changed": {
      const patched = patchParticipant(state, event.participant_id, { role: event.role });
      return {
        ...patched,
        approvers: event.role === "participant" ? patched.approvers : patched.approvers.filter((id) => id !== event.participant_id),
        trusted: event.role === "participant" ? patched.trusted : (patched.trusted ?? []).filter((id) => id !== event.participant_id),
        access_requests: without(patched.access_requests, event.participant_id),
      };
    }
    case "participant.revoked": {
      const gone = state.participants[event.participant_id];
      return {
        ...state,
        participants: without(state.participants, event.participant_id),
        departed: gone === undefined ? state.departed : { ...state.departed, [event.participant_id]: gone.name },
        approvers: state.approvers.filter((id) => id !== event.participant_id),
        trusted: (state.trusted ?? []).filter((id) => id !== event.participant_id),
        access_requests: without(state.access_requests, event.participant_id),
        briefing_requests: withoutAsker(state.briefing_requests, event.participant_id),
      };
    }
    case "briefing.requested":
      return { ...state, briefing_requests: { ...state.briefing_requests, [event.request.id]: event.request } };
    case "briefing.resolved":
      return { ...state, briefing_requests: without(state.briefing_requests, event.request_id) };
    case "briefing.sharing_changed":
      return { ...state, briefing_sharing: event.mode };
    case "briefing.imported":
      return { ...state, briefings_imported: [...state.briefings_imported, event.item].slice(-IMPORTS_KEPT) };
    case "access.requested":
      return { ...state, access_requests: { ...state.access_requests, [event.request.participant_id]: event.request } };
    case "access.resolved":
      return { ...state, access_requests: without(state.access_requests, event.participant_id) };
    case "link.admission_changed":
      return { ...state, admission: event.mode };
    case "join.requested":
      return { ...state, join_requests: { ...state.join_requests, [event.request.id]: event.request } };
    case "join.resolved":
      return { ...state, join_requests: without(state.join_requests, event.request_id) };
    case "chat.posted":
      return {
        ...state,
        chat: [
          ...state.chat,
          {
            id: event.message_id,
            author_id: event.author_id,
            text: event.text,
            ts: record.ts,
            to: event.to,
            mentions: event.mentions,
            agent_sees: event.agent_sees ?? false,
          },
        ].slice(-CHAT_LIMIT),
      };
    case "preview.changed":
      return { ...state, preview: normalizePreview(event.preview) };
    case "board.opened":
      return { ...state, board: { ...state.board, open: event.open } };
    case "board.stroked":
      return { ...state, board: { ...state.board, strokes: withinBudget([...state.board.strokes, event.stroke].slice(-BOARD_STROKES_LIMIT)) } };
    case "board.moved":
      return {
        ...state,
        board: { ...state.board, strokes: state.board.strokes.map((stroke) => (stroke.id === event.stroke_id ? { ...stroke, points: event.points as typeof stroke.points } : stroke)) },
      };
    case "board.erased":
      return { ...state, board: { ...state.board, strokes: state.board.strokes.filter((stroke) => stroke.id !== event.stroke_id) } };
    case "board.cleared":
      return {
        ...state,
        board: { ...state.board, strokes: event.author_id ? state.board.strokes.filter((stroke) => stroke.author_id !== event.author_id) : [] },
      };
    case "agent.changed":
      return { ...state, agent: event.agent, fast_agent: event.fast };
    case "session.prompt_mode_changed":
      return { ...state, prompt_mode: event.mode };
    case "host.handover_offered":
      return { ...state, handover: { participant_id: event.participant_id, name: event.name, accepted: false } };
    case "host.handover_accepted":
      return state.handover === null ? state : { ...state, handover: { ...state.handover, accepted: true } };
    case "host.handover_ended":
      return { ...state, handover: null };
    case "host.handed_over":
      return handedOver(state, event);
    case "trusted.changed": {
      const others = (state.trusted ?? []).filter((id) => id !== event.participant_id);
      return { ...state, trusted: event.enabled ? [...others, event.participant_id] : others };
    }
    case "approver.changed": {
      const others = state.approvers.filter((id) => id !== event.participant_id);
      return { ...state, approvers: event.enabled ? [...others, event.participant_id] : others };
    }
    case "session.permission_mode_changed":
      return { ...state, permission_mode: event.mode };
    case "session.chat_mode_changed":
      return { ...state, chat_mode: event.mode };
    case "agents.changed":
      return { ...state, agents: event.agents };
    case "usage.recorded":
      return { ...state, usage: addUsage(state.usage, event.lines) };
    case "background.changed":
      return { ...state, background: event.commands };
    case "steps.changed":
      return { ...state, steps: event.steps };
    case "mcp.changed":
      return { ...state, mcp: event.servers };
    case "context.usage":
      return { ...state, context: event.context };
    case "skills.changed":
      return { ...state, skills: event.skills };
    case "tools.loaded":
      return { ...state, loaded_tools: [...new Set([...state.loaded_tools, ...event.tools])] };
    case "plugins.changed": {
      const loaded = new Set(event.plugins.filter((plugin) => plugin.status === "loaded").map((plugin) => plugin.name));
      return { ...state, plugins: event.plugins, commands: event.commands, plugin_lines: state.plugin_lines.filter((line) => loaded.has(line.plugin)) };
    }
    case "plugin.line": {
      const kept = state.plugin_lines.filter((line) => line.plugin !== event.plugin);
      return { ...state, plugin_lines: event.text ? [...kept, { plugin: event.plugin, text: event.text }] : kept };
    }
    case "proposal.created":
      return { ...state, proposals: { ...state.proposals, [event.proposal.id]: event.proposal } };
    case "proposal.approved":
    case "proposal.rejected":
      return { ...state, proposals: without(state.proposals, event.proposal_id) };
    case "prompt.accepted":
      return append(
        state.run === null
          ? state
          : {
              ...state,
              queue: [
                ...state.queue,
                { prompt_id: event.prompt_id, author_id: event.author_id, text: event.text, delivery: event.delivery },
              ],
            },
        {
          id: event.prompt_id,
          kind: "prompt",
          author_id: event.author_id,
          text: event.text,
          tool: null,
          ok: null,
          output: "",
          via: event.via ?? null,
          display: event.display ?? null,
          attachments: event.attachments,
        },
      );
    case "prompt.dequeued": {
      if (!state.queue.some((entry) => entry.prompt_id === event.prompt_id)) return state;
      // A queued prompt joins the conversation when the agent takes it, after what the agent did
      // meanwhile; one that never reached it leaves no trace there. As in core/state.py.
      const entry = state.transcript.find((item) => item.id === event.prompt_id);
      const others = state.transcript.filter((item) => item.id !== event.prompt_id);
      return {
        ...state,
        queue: state.queue.filter((queued) => queued.prompt_id !== event.prompt_id),
        transcript: event.reason === "delivered" && entry !== undefined ? [...others, entry] : others,
      };
    }
    case "run.started":
      return {
        ...state,
        run: { id: event.run_id, prompt_id: event.prompt_id, provenance: event.provenance },
      };
    case "run.ended":
      return { ...state, run: null };
    case "message.ended":
      return append(state, {
        id: event.message_id,
        kind: "assistant",
        author_id: null,
        text: event.text,
        tool: null,
        ok: null,
        output: "",
        via: null,
        display: null,
        attachments: [],
      });
    case "context.compacted":
      return append(
        { ...state, summary: event.summary },
        {
          id: record.id,
          kind: "compaction",
          author_id: null,
          text: `context compacted (${event.tokens_before} tokens summarized)`,
          tool: null,
          ok: null,
          output: "",
          via: null,
          display: null,
          attachments: [],
        },
      );
    case "tool.started":
      return append(state, {
        id: event.call.id,
        kind: "tool",
        author_id: null,
        text: "",
        tool: event.call,
        ok: null,
        output: "",
        via: null,
        display: null,
        attachments: [],
      });
    case "tool.ended":
      return {
        ...state,
        transcript: state.transcript.map((entry) =>
          entry.id === event.call_id
            ? { ...entry, ok: event.ok, output: outputPreview(event.output) }
            : entry,
        ),
      };
    case "approval.requested":
      return { ...state, approvals: { ...state.approvals, [event.approval.id]: event.approval } };
    case "approval.resolved":
      return { ...state, approvals: without(state.approvals, event.approval_id) };
    case "question.asked":
      return { ...state, questions: { ...state.questions, [event.question.id]: event.question } };
    case "question.answered":
      return { ...state, questions: without(state.questions, event.question_id) };
    case "helper.changed": {
      const helpers = without(state.helpers, event.participant_id);
      return { ...state, helpers: event.helper ? { ...helpers, [event.participant_id]: event.helper } : helpers };
    }
    case "session.guest_agent_changed":
      return { ...state, guest_agent: event.mode };
    case "peer.asked":
      return { ...state, peer_requests: { ...state.peer_requests, [event.request.id]: event.request } };
    case "peer.resolved":
      return { ...state, peer_requests: without(state.peer_requests, event.request_id) };
    case "delegation.requested":
      return { ...state, delegations: { ...state.delegations, [event.delegation.id]: event.delegation } };
    case "delegation.accepted": {
      const found = state.delegations[event.delegation_id];
      return found ? { ...state, delegations: { ...state.delegations, [event.delegation_id]: { ...found, status: "working" } } } : state;
    }
    case "delegation.finished":
      return { ...state, delegations: without(state.delegations, event.delegation_id) };
    case "policy.rule_added":
      return { ...state, policy: [...state.policy, event.rule] };
    case "policy.rule_removed":
      return { ...state, policy: state.policy.filter((rule) => rule.id !== event.rule_id) };
    case "attachment.added":
      return {
        ...state,
        attachments: { ...state.attachments, [event.attachment.id]: event.attachment },
      };
    default:
      return state;
  }
}

// The seat `p_host` passes to the participant who took it, and its old holder is a participant. What
// each wrote stays theirs. Mirrors core/state.py `_handed_over`.
const HOST_SEAT = "p_host";

function handedOver(state: SessionState, event: Extract<EventRecord["event"], { type: "host.handed_over" }>): SessionState {
  const took = event.participant_id;
  const own = (person: string): string => (person === HOST_SEAT ? event.former_host_id : person === took ? HOST_SEAT : person);
  const skipped = new Set([HOST_SEAT, took, event.former_host_id]);
  const participants = Object.fromEntries(Object.entries(state.participants).filter(([id]) => !skipped.has(id)));
  participants[event.former_host_id] = { id: event.former_host_id, name: event.former_host_name, role: "participant", connected: false, sealed: false };
  participants[HOST_SEAT] = { id: HOST_SEAT, name: event.name, role: "host", connected: false, sealed: false };
  return {
    ...state,
    participants,
    handover: null,
    handovers: state.handovers + 1,
    // Mirrors the host: a new host names its own approvers and decides who may walk in.
    approvers: [],
    trusted: [],
    admission: "approve",
    briefing_sharing: "ask",
    access_requests: without(state.access_requests, took),
    briefing_requests: Object.fromEntries(
      Object.entries(state.briefing_requests).filter(([, ask]) => ask.participant_id !== HOST_SEAT && ask.participant_id !== took),
    ),
    transcript: state.transcript.map((entry) => (entry.author_id == null ? entry : { ...entry, author_id: own(entry.author_id) })),
    chat: state.chat.map((entry) => ({
      ...entry,
      author_id: own(entry.author_id),
      to: entry.to === null ? null : own(entry.to),
      mentions: entry.mentions.map(own),
    })),
    proposals: Object.fromEntries(Object.entries(state.proposals).map(([id, proposal]) => [id, { ...proposal, author_id: own(proposal.author_id) }])),
    attachments: Object.fromEntries(Object.entries(state.attachments).map(([id, meta]) => [id, { ...meta, owner_id: own(meta.owner_id) }])),
    board: { ...state.board, strokes: state.board.strokes.map((stroke) => ({ ...stroke, author_id: own(stroke.author_id) })) },
  };
}

function patchParticipant(
  state: SessionState,
  participantId: string,
  changes: Partial<SessionState["participants"][string]>,
): SessionState {
  const participant = state.participants[participantId];
  if (participant === undefined) {
    return state;
  }
  return {
    ...state,
    participants: { ...state.participants, [participantId]: { ...participant, ...changes } },
  };
}

function append(state: SessionState, entry: TranscriptEntry): SessionState {
  return { ...state, transcript: [...state.transcript, entry].slice(-TRANSCRIPT_LIMIT) };
}

function withoutAsker<V extends { participant_id: string }>(map: Record<string, V>, participantId: string): Record<string, V> {
  return Object.fromEntries(Object.entries(map).filter(([, ask]) => ask.participant_id !== participantId));
}

function without<V>(map: Record<string, V>, key: string): Record<string, V> {
  const { [key]: _removed, ...rest } = map;
  return rest;
}

function addUsage(total: UsageLine[], lines: UsageLine[]): UsageLine[] {
  const merged = new Map(total.map((line) => [`${line.role}\u0000${line.model}\u0000${line.agent}`, line]));
  for (const line of lines) {
    const key = `${line.role}\u0000${line.model}\u0000${line.agent}`;
    const previous = merged.get(key);
    merged.set(
      key,
      previous === undefined
        ? line
        : {
            ...previous,
            uses: previous.uses + line.uses,
            usage: {
              input_tokens: previous.usage.input_tokens + line.usage.input_tokens,
              output_tokens: previous.usage.output_tokens + line.usage.output_tokens,
              cache_read_tokens: previous.usage.cache_read_tokens + line.usage.cache_read_tokens,
              cache_write_tokens: previous.usage.cache_write_tokens + line.usage.cache_write_tokens,
            },
          },
    );
  }
  return [...merged.values()];
}

/** The start of a tool's output, and its closing "[...]" signature line when it has one (mirrors
 * the host's transcript preview). */
export function outputPreview(output: string, limit: number = OUTPUT_PREVIEW_CHARS): string {
  if (output.length <= limit) return output;
  const at = output.lastIndexOf("\n\n[");
  const tail = at >= 0 && output.length - at <= 300 && output.trimEnd().endsWith("]") ? output.slice(at) : "";
  return output.slice(0, limit - tail.length) + tail;
}
