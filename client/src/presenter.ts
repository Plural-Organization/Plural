import type { Projection } from "./projection";
import type { ContextView, Participant, PermissionMode, PolicyRuleView, SessionState } from "./protocol";

// The modes a key press cycles through. "danger" is left out on purpose: it is turned on by name, with a warning, never by one key.
export const PERMISSION_MODES: readonly PermissionMode[] = ["default", "accept_edits", "plan", "auto"];

/** The modes a host is offered: the sandbox only where its computer has one. */
export function permissionModes(sandbox: boolean): readonly PermissionMode[] {
  return sandbox ? ["default", "accept_edits", "sandbox", "plan", "auto"] : PERMISSION_MODES;
}

export const PERMISSION_LABELS: Record<PermissionMode, string> = {
  default: "ask before changes",
  accept_edits: "accept edits",
  sandbox: "sandboxed commands",
  plan: "plan mode",
  auto: "auto mode",
  danger: "danger mode",
};

export function nextPermissionMode(mode: PermissionMode): PermissionMode {
  return PERMISSION_MODES[(PERMISSION_MODES.indexOf(mode) + 1) % PERMISSION_MODES.length] ?? "default";
}

export function label(state: SessionState, participant: Participant): string {
  const twins = Object.values(state.participants).filter((other) => other.name === participant.name);
  return twins.length < 2 ? participant.name : `${participant.name} #${participant.id.slice(-4)}`;
}

export function ruleLine(rule: PolicyRuleView): string {
  return `${rule.action.padEnd(5)} ${rule.tool} ${rule.pattern}`;
}

export function status(projection: Projection): string {
  const state = projection.state;
  if (state.run === null) {
    return "";
  }
  if (projection.compacting !== null) {
    return "… compacting the context";
  }
  if (Object.keys(state.approvals).length > 0) {
    return "… waiting for host approval";
  }
  const last = state.transcript.at(-1);
  if (last !== undefined && last.tool !== null && last.ok === null) {
    return `… running ${last.tool.name}`;
  }
  if (projection.reasoning > 0) {
    return `… thinking (${projection.reasoning} chars)`;
  }
  return "… waiting for the model";
}

export interface ContextMeter {
  percent: number;
  tokens: string;
  window: string;
  level: "ok" | "warn" | "danger";
}

export function contextMeter(state: SessionState): ContextMeter | null {
  const context = state.context;
  if (context === null || context.window <= 0) {
    return null;
  }
  const share = contextShare(context);
  return {
    percent: Math.min(100, Math.round(share * 100)),
    tokens: shortTokens(context.tokens),
    window: shortTokens(compactionPoint(context)),
    level: share >= 1 ? "danger" : share >= 0.75 ? "warn" : "ok",
  };
}

/** Where the agent summarizes the conversation on its own: the room it really has, often far below the model's window. */
export function compactionPoint(context: ContextView): number {
  return Math.round(context.window * context.compact_at);
}

/** How full the context is, as a share of the compaction point: 1 is when the agent summarizes. */
export function contextShare(context: ContextView): number {
  const point = compactionPoint(context);
  return point > 0 ? context.tokens / point : 0;
}

export function shortTokens(count: number): string {
  return count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${Math.round(count / 1000)}K` : String(count);
}
