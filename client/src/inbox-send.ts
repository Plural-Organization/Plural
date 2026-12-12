// `/ask @name text`, `/task`, `/review`, `/handoff` and `/tell`: work for a colleague, sent through the hub's inbox (ADR 0026).
import type { InboxKind, OrgMember } from "./protocol/hub";

export const SEND_COMMANDS = { ask: "ask", task: "task", review: "review", handoff: "handoff", tell: "message" } as const satisfies Record<string, InboxKind>;
export type SendCommand = keyof typeof SEND_COMMANDS;

export const isSendCommand = (name: string): name is SendCommand => Object.hasOwn(SEND_COMMANDS, name);

export interface ParsedSend {
  kind: InboxKind;
  /** What was typed after `@`, up to the first space, or the whole quoted name. */
  target: string;
  text: string;
}

const MAX_TEXT = 8_000;

/** `argument` is what follows the command: `@Aigerim look at the handler`, or `@"Aigerim K" look...`. Null if it does not fit. */
export function parseSend(name: SendCommand, argument: string): ParsedSend | null {
  // One \s, not \s+: next to [\s\S]+ it backtracks over every run of spaces. The text is trimmed below.
  const match = /^@(?:"([^"]+)"|(\S+))\s([\s\S]+)$/.exec(argument.trim());
  if (match === null) return null;
  const text = match[3]!.trim();
  if (text === "" || text.length > MAX_TEXT) return null;
  return { kind: SEND_COMMANDS[name], target: (match[1] ?? match[2])!, text };
}

export type Colleague = { ok: true; member: OrgMember } | { ok: false; reason: "none" | "ambiguous" | "self" };

/** The member `target` names: by name without case, or by account id. Never the sender, never a guess among several. */
export function findColleague(target: string, members: readonly OrgMember[], me: string): Colleague {
  const wanted = target.trim().toLowerCase();
  const found = members.filter((member) => member.account_id.toLowerCase() === wanted || member.name.toLowerCase() === wanted);
  if (found.length > 1) return { ok: false, reason: "ambiguous" };
  const [member] = found;
  if (member === undefined) return { ok: false, reason: "none" };
  return member.account_id === me ? { ok: false, reason: "self" } : { ok: true, member };
}
