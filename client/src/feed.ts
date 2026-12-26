import { withDefaults } from "./reduce";
import { mentionsMe } from "./chat";
import { label, shortTokens } from "./presenter";
import type { Projection } from "./projection";
import type { Event, Participant, Role, SessionState, ToolCallView, TranscriptEntry } from "./protocol";

export const TOOL_OUTPUT_LIMIT = 20_000;
export const LIVE_OUTPUT_LIMIT = 8000;

export type Tone = "dim" | "ok" | "warn" | "danger" | "accent";
export type ToolStatus = "running" | "ok" | "failed";

export type FeedItem =
  | { kind: "banner"; id: string; room: string; version: string; guestLink: string | null }
  | {
      kind: "user";
      id: string;
      participantId: string;
      name: string;
      role: Role;
      viaProposal: boolean;
      /** A colleague's inbox item the host put to work (ADR 0026). */
      viaInbox?: boolean;
      text: string;
      files?: string[];
      /** The plugin command that sent it; `full` is what the agent got when the room sees a short `text`. */
      via?: string | null;
      full?: string | null;
    }
  | {
      kind: "chat";
      id: string;
      authorId: string;
      name: string;
      text: string;
      to: string | null;
      toName: string | null;
      mine: boolean;
      mentioned: boolean;
      /** Written in mention mode: the agent reads it before its next run. */
      agentSees: boolean;
    }
  | { kind: "assistant"; id: string; text: string; streaming: boolean }
  | { kind: "tool"; id: string; call: ToolCallView; status: ToolStatus; output: string; diff: string | null; live: string }
  // `code`, when given, is the command or call the text starts with, for a client that sets it apart.
  // `action: "agent"` marks a run the agent's provider failed, where a host may pick another agent.
  | { kind: "notice"; id: string; tone: Tone; text: string; action?: "board" | "done" | "agent"; code?: string }
  | { kind: "briefing"; id: string; from: string; text: string; asOf: number; update: boolean }
  | { kind: "shown"; id: string; command: string; title: string; text: string };

export interface Feed {
  items: FeedItem[];
  approvals: Record<string, ToolCallView>;
  history: boolean;
  counter: number;
  /** Prompts waiting for the agent, by id: they join `items` when it takes them, so they stand where it did. */
  held: Record<string, FeedItem>;
}

export function emptyFeed(): Feed {
  return { items: [], approvals: {}, history: false, counter: 0, held: {} };
}

export function withBanner(feed: Feed, banner: Extract<FeedItem, { kind: "banner" }>): Feed {
  return { ...feed, items: [banner, ...feed.items] };
}

const REPEAT = / ×(\d+)$/;

/** The `code` of the line that says someone attached a file. It is not a conversation yet: a room with only these is still a start. */
export const ATTACHED_NOTICE = "attachment";
const DEMO_NOTICE = "demo";

// The same notice again straight after itself (a dozen requests that all timed out) is one line with a count.
export function withNotice(feed: Feed, tone: Tone, text: string, action?: "done" | "agent", code?: string): Feed {
  const last = feed.items[feed.items.length - 1];
  if (last?.kind === "notice" && last.tone === tone && last.action === action && last.code === code) {
    const seen = REPEAT.exec(last.text);
    if (last.text.replace(REPEAT, "") === text) {
      const count = seen ? Number(seen[1]) + 1 : 2;
      return { ...feed, items: [...feed.items.slice(0, -1), { ...last, text: `${text} ×${count}` }] };
    }
  }
  const counter = feed.counter + 1;
  return { ...feed, counter, items: [...feed.items, { kind: "notice", id: `n${counter}`, tone, text, ...(action ? { action } : {}), ...(code ? { code } : {}) }] };
}

export function lastReply(feed: Feed): string {
  const parts: string[] = [];
  for (let index = feed.items.length - 1; index >= 0; index -= 1) {
    const item = feed.items[index];
    if (item?.kind === "user") {
      break;
    }
    if (item?.kind === "assistant" && item.text.trim() !== "") {
      parts.unshift(item.text.trim());
    }
  }
  return parts.join("\n\n");
}

/** What a person is called: also one who was put out, whose messages stay. */
function personName(state: SessionState, id: string): string {
  const participant = state.participants[id];
  return participant ? label(state, participant) : (state.departed[id] ?? id);
}

function replace(items: FeedItem[], id: string, change: (item: FeedItem) => FeedItem): FeedItem[] {
  return items.map((item) => (item.id === id ? change(item) : item));
}

export function absorb(feed: Feed, event: Event, projection: Projection): Feed {
  const state = projection.state;
  const nameOf = (participantId: string | null): string => {
    return participantId === null ? "system" : personName(state, participantId);
  };
  const note = (tone: Tone, text: string): Feed => withNotice(feed, tone, text);

  switch (event.type) {
    case "session.welcome":
      // A host welcomes a connection again each time it renews its token: the note is said once.
      return event.agent.startsWith("demo") && !feed.items.some((item) => item.kind === "notice" && item.code === DEMO_NOTICE)
        ? withNotice(
            feed,
            "warn",
            "demo agent: it follows a fixed script, so any text just lists the folder and `$ cmd` runs a command.\nFor a real model set ANTHROPIC_API_KEY, or PLURAL_PROVIDER=openai with PLURAL_MODEL and PLURAL_BASE_URL.",
            undefined,
            DEMO_NOTICE,
          )
        : feed;
    case "session.snapshot":
      return loadHistory(feed, withDefaults(event.state), event.streaming, projection.meId);
    case "board.opened": {
      const counter = feed.counter + 1;
      const who = event.by === projection.meId ? "you" : nameOf(event.by);
      const text = event.open ? `${who} opened the board` : `${who} closed the board`;
      return { ...feed, counter, items: [...feed.items, { kind: "notice", id: `n${counter}`, tone: "dim", text, ...(event.open ? { action: "board" as const } : {}) }] };
    }
    case "chat.posted":
      return {
        ...feed,
        items: [
          ...feed.items,
          chatItem(
            {
              id: event.message_id,
              author_id: event.author_id,
              text: event.text,
              to: event.to,
              mentions: event.mentions,
              agent_sees: event.agent_sees ?? false,
            },
            state,
            projection.meId,
          ),
        ],
      };
    // Who comes and goes is in the people list, not in the chat: a connection that drops and comes back
    // would fill the conversation with "joined" and "left".
    case "participant.joined":
    case "participant.left":
      return feed;
    case "participant.role_changed":
      return note("dim", `${nameOf(event.participant_id)} is now ${event.role}`);
    case "participant.revoked":
      return note("danger", `access revoked for ${nameOf(event.participant_id)}`);
    case "briefing.requested":
      return event.request.participant_id === projection.meId
        ? note("dim", "you asked for a briefing of this session, waiting for the host")
        : note("warn", `${nameOf(event.request.participant_id)} asks for a briefing of this session${event.request.focus ? `: ${event.request.focus}` : ""}`);
    case "briefing.resolved":
      if (event.participant_id !== projection.meId) {
        return note("dim", `${event.decision === "granted" ? "you agreed to" : "you refused"} a briefing for ${nameOf(event.participant_id)}`);
      }
      return event.decision === "granted" ? note("dim", "the host agreed, the briefing is being written") : note("warn", "the host said no to the briefing");
    case "briefing.delivered": {
      if (event.to !== projection.meId) {
        return note("dim", `the briefing for ${nameOf(event.to)} ${event.error ? "could not be written" : "was written"}`);
      }
      if (event.error) {
        return note("danger", `the briefing could not be written: ${event.error}`);
      }
      const counter = feed.counter + 1;
      const host = Object.values(state.participants).find((person) => person.role === "host");
      const from = host ? label(state, host) : "the host";
      return { ...feed, counter, items: [...feed.items, { kind: "briefing", id: `b${counter}`, from, text: event.text, asOf: event.as_of_seq, update: event.update }] };
    }
    case "plugin.context": {
      const first = event.text.split("\n")[0] ?? "";
      const more = event.text.length > first.length ? ` (+${event.text.length - first.length} chars)` : "";
      return note("dim", `context from the ${event.plugin} plugin for the agent: ${first.slice(0, 160)}${more}`);
    }
    case "plugin.shown": {
      const counter = feed.counter + 1;
      return { ...feed, counter, items: [...feed.items, { kind: "shown", id: `s${counter}`, command: event.command, title: event.title, text: event.text }] };
    }
    case "briefing.sharing_changed":
      return note("accent", { off: "this session shares no briefings", ask: "briefings of this session are given when you agree", team: "briefings of this session are given to anyone who asks" }[event.mode]);
    case "briefing.imported":
      return note("ok", `${event.item.source}'s briefing${event.item.as_of_seq === null ? "" : ` (as of event ${event.item.as_of_seq})`} is now in the agent's notes`);
    case "access.requested": {
      if (event.request.participant_id === projection.meId) {
        return note("dim", "you asked the host for the right to write, waiting for an answer");
      }
      const reason = event.request.note ? `: ${event.request.note}` : "";
      return note("warn", `${nameOf(event.request.participant_id)} asks for the right to write${reason}`);
    }
    case "access.resolved": {
      const granted = event.decision === "granted";
      if (event.participant_id === projection.meId) {
        return note(granted ? "ok" : "warn", granted ? "the host let you write" : "the host said no for now, you can ask again in a few minutes");
      }
      return note("dim", `${granted ? "you let" : "you said no to"} ${nameOf(event.participant_id)}${granted ? " write" : ""}`);
    }
    case "session.chat_mode_changed":
      return note(
        "accent",
        event.mode === "mention"
          ? "the agent answers messages that tag @plrl; everything else is chat it reads"
          : "the agent answers every message; /team writes to people only",
      );
    case "session.prompt_mode_changed":
      return note(
        "accent",
        event.mode === "open"
          ? "prompts are open: participants prompt the agent directly"
          : "prompts are in review: the host approves each participant prompt",
      );
    case "host.handover_offered":
      return note("warn", `the host offered its seat to ${event.name}`);
    case "host.handover_accepted":
      return note("accent", `${nameOf(event.participant_id)} accepted and is taking the session over`);
    case "host.handover_ended":
      return note("dim", event.reason === "declined" ? "the host was not taken over: it was declined" : event.reason === "expired" ? "the host was not taken over: nobody took it in time" : "the handover was called off");
    case "host.handed_over":
      return note("warn", `${event.name} is the host now; ${event.former_host_name} is a participant`);
    case "trusted.changed":
      return note(
        event.enabled ? "warn" : "accent",
        event.enabled
          ? `the host trusts ${nameOf(event.participant_id)}: what their prompts start writes and runs without asking`
          : `${nameOf(event.participant_id)} is no longer trusted: their runs ask the host again`,
      );
    case "approver.changed":
      return note(
        "accent",
        event.enabled
          ? `${nameOf(event.participant_id)} can now approve tool calls for the host`
          : `${nameOf(event.participant_id)} can no longer approve tool calls`,
      );
    case "skills.changed": {
      const parts = [
        event.added.length > 0 ? `added ${event.added.join(", ")}` : "",
        event.removed.length > 0 ? `removed ${event.removed.join(", ")}` : "",
      ].filter(Boolean);
      return parts.length > 0 ? note("accent", `skills: ${parts.join(" · ")}`) : feed;
    }
    case "tools.loaded":
      return note("dim", `the agent loaded ${event.tools.join(", ")}`);
    case "plugins.changed": {
      const failed = event.plugins.filter((plugin) => plugin.status === "failed");
      return failed.length > 0
        ? note("warn", failed.map((plugin) => `plugin ${plugin.name} failed: ${plugin.error ?? "unknown error"}`).join("\n"))
        : feed;
    }
    case "command.invoked":
      return note("dim", `${nameOf(event.invoker_id)} ran /${event.command}${event.args ? ` ${event.args}` : ""}`);
    case "command.replied":
      return note(event.ok ? "accent" : "danger", `/${event.command} · ${event.text}`);
    case "prompt.dequeued": {
      const { [event.prompt_id]: waiting, ...held } = feed.held;
      if (event.reason !== "delivered") {
        // The queue above the box showed it; a stop that throws it away says so here.
        return event.reason === "dropped" ? withNotice({ ...feed, held }, "dim", "a queued prompt was not sent: the run was stopped") : { ...feed, held };
      }
      if (feed.items.some((item) => item.id === event.prompt_id)) return { ...feed, held };
      const entry = state.transcript.find((item) => item.id === event.prompt_id);
      const item = waiting ?? (entry ? fromEntry(entry, state, feed.counter) : null);
      return item ? { ...feed, held, items: [...feed.items, item] } : { ...feed, held };
    }
    case "proposal.created":
      return note("warn", `${nameOf(event.proposal.author_id)} proposes: ${event.proposal.text}`);
    case "proposal.approved":
      return note("ok", `proposal approved by ${nameOf(event.decided_by)}`);
    case "proposal.rejected":
      return note("danger", `proposal rejected by ${nameOf(event.decided_by)}`);
    case "prompt.accepted": {
      const author = state.participants[event.author_id];
      const item: FeedItem = {
        kind: "user",
        id: event.prompt_id,
        participantId: event.author_id,
        name: author ? label(state, author) : event.author_id,
        role: author?.role ?? event.provenance.initiator_role,
        viaProposal: event.provenance.origin === "proposal",
        viaInbox: event.provenance.origin === "inbox",
        ...promptText(event.text, event.via, event.display),
        files: event.attachments.map((id) => state.attachments[id]?.name ?? "a file"),
      };
      // While the agent is busy it waits in the queue, not in the conversation.
      return state.queue.some((queued) => queued.prompt_id === event.prompt_id)
        ? { ...feed, held: { ...feed.held, [event.prompt_id]: item } }
        : { ...feed, items: [...feed.items, item] };
    }
    case "run.ended": {
      const settled = {
        ...feed,
        items: feed.items.map((item): FeedItem => {
          if (item.kind === "assistant" && item.streaming) {
            return { ...item, streaming: false };
          }
          if (item.kind === "tool" && item.status === "running") {
            return { ...item, status: "failed" };
          }
          return item;
        }),
      };
      if (event.reason === "aborted") {
        return withNotice(settled, "dim", "The agent was stopped");
      }
      if (event.reason === "error" || event.reason === "limit") {
        return withNotice(
          settled,
          "danger",
          `run ${event.reason === "limit" ? "stopped" : "failed"}${event.error ? `: ${event.error}` : ""}`,
          event.reason === "error" ? "agent" : undefined,
        );
      }
      return settled;
    }
    case "message.started":
      return {
        ...feed,
        items: [...feed.items, { kind: "assistant", id: event.message_id, text: "", streaming: true }],
      };
    case "session.live":
      return {
        ...feed,
        items: feed.items.map((item) => (item.kind === "assistant" && item.streaming ? { ...item, text: event.streaming[item.id] ?? item.text } : item)),
      };
    case "message.delta": {
      if (event.thinking) {
        return feed;
      }
      const exists = feed.items.some((item) => item.id === event.message_id);
      const items = exists
        ? replace(feed.items, event.message_id, (item) =>
            item.kind === "assistant" ? { ...item, text: item.text + event.text } : item,
          )
        : [...feed.items, { kind: "assistant" as const, id: event.message_id, text: event.text, streaming: true }];
      return { ...feed, items };
    }
    case "message.ended": {
      const exists = feed.items.some((item) => item.id === event.message_id);
      if (!exists) {
        return event.text
          ? { ...feed, items: [...feed.items, { kind: "assistant", id: event.message_id, text: event.text, streaming: false }] }
          : feed;
      }
      if (!event.text) {
        return { ...feed, items: feed.items.filter((item) => item.id !== event.message_id) };
      }
      return {
        ...feed,
        items: replace(feed.items, event.message_id, () => ({
          kind: "assistant",
          id: event.message_id,
          text: event.text,
          streaming: false,
        })),
      };
    }
    case "tool.started":
      return {
        ...feed,
        items: [
          ...feed.items,
          { kind: "tool", id: event.call.id, call: event.call, status: "running", output: "", diff: null, live: "" },
        ],
      };
    case "tool.output":
      return {
        ...feed,
        items: replace(feed.items, event.call_id, (item) =>
          item.kind === "tool" && item.status === "running"
            ? { ...item, live: (item.live + event.chunk).slice(-LIVE_OUTPUT_LIMIT) }
            : item,
        ),
      };
    case "tool.ended":
      return {
        ...feed,
        items: replace(feed.items, event.call_id, (item) =>
          item.kind === "tool"
            ? {
                ...item,
                status: event.ok ? "ok" : "failed",
                output: clipOutput(event.output),
                diff: event.diff,
                live: "",
              }
            : item,
        ),
      };
    case "question.answered": {
      if (event.skipped) return note("dim", event.answered_by ? `${nameOf(event.answered_by)} skipped the agent's question` : "the agent's question was closed");
      return note("dim", `${nameOf(event.answered_by)} answered: ${event.answers.join(" · ")}`);
    }
    case "session.guest_agent_changed":
      return note("accent", event.mode === "own" ? "guests' prompts now go to the agents they lend" : "guests' prompts now go to the host's agent");
    case "peer.resolved":
      return event.granted ? feed : note("dim", `${event.decided_by ? nameOf(event.decided_by) : "the host"} kept ${nameOf(event.participant_id)}'s session out`);
    case "peer.answered":
      return event.error ? note("warn", `the answer for ${nameOf(event.to)}'s session failed: ${event.error}`) : note("dim", `answered ${nameOf(event.to)}'s session`);
    case "helper.changed":
      return note("dim", event.helper ? `${nameOf(event.participant_id)} lends their ${event.helper.agent}` : `${nameOf(event.participant_id)} stopped lending their agent`);
    case "delegation.accepted": {
      const task = state.delegations[event.delegation_id];
      return note("dim", `${task ? nameOf(task.to) : "a teammate"}'s agent took the task`);
    }
    case "delegation.finished": {
      const who = nameOf(event.to);
      switch (event.outcome) {
        case "done":
          return note("dim", `${who}'s agent reported back`);
        case "declined":
          return note("dim", `${who} turned the task down`);
        default:
          return note("warn", `${who}'s task ended: ${event.error ?? event.outcome}`);
      }
    }
    case "approval.requested":
      return { ...feed, approvals: { ...feed.approvals, [event.approval.id]: event.approval.call } };
    case "approval.resolved": {
      const call = feed.approvals[event.approval_id];
      const { [event.approval_id]: _gone, ...rest } = feed.approvals;
      const next = { ...feed, approvals: rest };
      const subject = call ? `${call.name} ${call.subject}`.trim() : "tool call";
      const who = event.resolved_by === null ? "timeout" : nameOf(event.resolved_by);
      // A task for a teammate's agent reads as people, not as a tool call.
      if (call?.name === "teammate") {
        const person = String(call.args["person"] ?? "a teammate");
        const allowed = event.decision !== "reject" && event.decision !== "block";
        return withNotice(next, "dim", allowed ? `${who} let the agent ask ${person}'s agent for help` : `${who} kept the task away from ${person}`);
      }
      if (event.put_off) {
        // Nothing ran and nobody refused, so the call leaves no failed step behind.
        return withNotice({ ...next, items: next.items.filter((item) => item.id !== call?.id) }, "dim", `${subject}: put aside, ${who} wrote to the agent`, undefined, call ? subject : undefined);
      }
      if (event.decision === "reject" || event.decision === "block") {
        return withNotice(next, "danger", `${subject}: ${event.decision === "block" ? "blocked" : "rejected"} (${who})`, undefined, call ? subject : undefined);
      }
      if (event.resolved_by !== projection.meId) {
        return withNotice(next, "ok", `${subject}: allowed${event.decision === "always" ? " for the session" : ""} (${who})`, undefined, call ? subject : undefined);
      }
      return next;
    }
    case "policy.rule_added": {
      // A rule for every call of a tool reads as plain words; a narrower one keeps its pattern.
      const tool = displayTool(event.rule.tool);
      const what = event.rule.pattern === "*" ? tool : `${tool} ${event.rule.pattern}`;
      const text = event.rule.action === "allow" ? `the agent may use ${what} without asking` : event.rule.action === "deny" ? `the agent may not use ${what}` : `the agent asks before using ${what}`;
      return note("dim", text);
    }
    case "policy.rule_removed":
      // Removing a rule is the first half of changing one; the new rule says what changed.
      return feed;
    case "context.compacted":
      // Coded, so a screen can draw it as a quiet divider in the transcript rather than as a line of the answer.
      return withNotice(feed, "dim", `context compacted: ${shortTokens(event.tokens_before)} tokens summarized`, undefined, "compacted");
    case "files.restored": {
      // Coded, so a screen can say it in its own language; the names stand one to a line.
      const text = [...event.restored.map((path) => `restored ${path}`), ...event.left.map((path) => `left ${path}`)].join("\n");
      return withNotice(feed, "dim", text, undefined, "restored");
    }
    case "attachment.added":
      return withNotice(feed, "dim", `${nameOf(event.attachment.owner_id)} attached ${event.attachment.name}`, undefined, ATTACHED_NOTICE);
    case "invite.created":
      // The app copies it as a link to its web page and says so; the bare room address would only confuse.
      return feed;
    case "import.link":
      return note(
        event.url === null ? "warn" : "ok",
        event.url === null
          ? "no import address: this host is not connected to the MCP gateway (it runs with --local)"
          : `connect this address in Claude, ChatGPT or Grok as a custom connector, then ask the chat to send its context to Plural:\n${event.url}`,
      );
    case "error":
      return note("danger", event.message);
    case "relay.status":
      return event.connected ? note("ok", "relay: connected again") : note("warn", event.reason ?? "relay: not connected");
    default:
      return feed;
  }
}

function chatItem(
  entry: { id: string; author_id: string; text: string; to: string | null; mentions: string[]; agent_sees?: boolean },
  state: SessionState,
  meId: string | null,
): FeedItem {
  const nameOf = (participantId: string): string => personName(state, participantId);
  return {
    kind: "chat",
    id: entry.id,
    authorId: entry.author_id,
    name: nameOf(entry.author_id),
    text: entry.text,
    to: entry.to,
    toName: entry.to === null ? null : nameOf(entry.to),
    mine: entry.author_id === meId,
    mentioned: mentionsMe(entry, meId),
    agentSees: entry.agent_sees ?? false,
  };
}

function loadHistory(
  feed: Feed,
  state: SessionState,
  streaming: Record<string, string>,
  meId: string | null,
): Feed {
  // A second snapshot comes after the host's seat moved: what the feed holds may not be in the new
  // host's log, so the conversation is built again from the snapshot.
  const items: FeedItem[] = feed.history ? feed.items.filter((item) => item.kind === "banner") : [...feed.items];
  let counter = feed.counter;
  const queued = new Set(state.queue.map((entry) => entry.prompt_id));
  for (const entry of state.transcript) {
    // An older host keeps a waiting prompt where it was sent: it shows above the box instead.
    if (queued.has(entry.id)) continue;
    counter += 1;
    const item = fromEntry(entry, state, counter);
    if (item) {
      items.push(item);
    }
  }
  for (const [messageId, text] of Object.entries(streaming)) {
    items.push({ kind: "assistant", id: messageId, text, streaming: true });
  }
  // The host closed or failed while the agent was answering: the half that was shown is in no log, so say it was cut.
  const last = state.transcript.at(-1);
  if (state.run === null && Object.keys(streaming).length === 0 && last !== undefined && (last.kind === "prompt" || last.kind === "tool") && !queued.has(last.id)) {
    counter += 1;
    items.push({ kind: "notice", id: `h${counter}`, tone: "warn", text: "the agent stopped before it finished this answer", code: "cut" });
  }
  for (const entry of state.chat) {
    items.push(chatItem(entry, state, meId));
  }
  // The agent's notes were filled before this client came in, so the feed would never say so.
  for (const entry of state.briefings_imported) {
    counter += 1;
    items.unshift({ kind: "notice", id: `n${counter}`, tone: "ok", text: `${entry.source} is in the agent's notes (${entry.chars.toLocaleString("en")} characters)` });
  }
  const approvals = Object.fromEntries(Object.values(state.approvals).map((approval) => [approval.id, approval.call]));
  return { ...feed, items, counter, approvals, history: true };
}

function promptText(text: string, via: string | null | undefined, display: string | null | undefined): { text: string; via: string | null; full: string | null } {
  return display ? { text: display, via: via ?? null, full: text } : { text, via: via ?? null, full: null };
}

function fromEntry(entry: TranscriptEntry, state: SessionState, counter: number): FeedItem | null {
  switch (entry.kind) {
    case "prompt": {
      const author: Participant | undefined = state.participants[entry.author_id ?? ""];
      return {
        kind: "user",
        id: entry.id,
        participantId: entry.author_id ?? "",
        name: entry.author_id ? personName(state, entry.author_id) : "system",
        role: author?.role ?? "participant",
        viaProposal: false,
        ...promptText(entry.text, entry.via, entry.display),
        // A host older than 0.3.0 sends no attachments on its entries.
        ...(entry.attachments?.length ? { files: entry.attachments.map((id) => state.attachments[id]?.name ?? "a file") } : {}),
      };
    }
    case "assistant":
      // The message id, as in the live feed, so every client names the same reply the same way.
      return entry.text ? { kind: "assistant", id: entry.id, text: entry.text, streaming: false } : null;
    case "tool":
      if (entry.tool === null) {
        return null;
      }
      return {
        kind: "tool",
        id: entry.id,
        call: entry.tool,
        status: entry.ok === null ? "running" : entry.ok ? "ok" : "failed",
        output: entry.output,
        diff: null,
        live: "",
      };
    case "compaction":
      return { kind: "notice", id: `h${counter}`, tone: "dim", text: entry.text, code: "compacted" };
  }
}

const TOOL_WORDS: Record<string, string> = { teammate: "teammates' agents", ask_session: "the team's other sessions", ask_user: "questions to you", agent: "sub-agents" };

function displayTool(tool: string): string {
  return TOOL_WORDS[tool] ?? tool;
}

/** Long output keeps its start, and its closing "[...]" signature line when it has one: the
 * sub-agent and teammate rows read who answered and how much it did from that line. */
export function clipOutput(output: string): string {
  if (output.length <= TOOL_OUTPUT_LIMIT) return output;
  const at = output.lastIndexOf("\n\n[");
  const tail = at >= 0 && output.length - at <= 300 && output.trimEnd().endsWith("]") ? output.slice(at) : "";
  return output.slice(0, TOOL_OUTPUT_LIMIT - tail.length) + tail;
}
