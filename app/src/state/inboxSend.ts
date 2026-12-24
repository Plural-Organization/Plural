// Sending work to a colleague from the composer (ADR 0026): who is meant, in which organization, and what the hub says.
import { findColleague, HubError, type HubInboxItem, type HubInboxKind, type OrganizationView, type OrgMember, type ParsedSend } from "@plural/client";
import { heard } from "~/i18n/heard";

/** The part of the hub this needs, so a test can stand in for it. */
export interface InboxHub {
  organizations(): Promise<OrganizationView[]>;
  members(organization: string): Promise<OrgMember[]>;
  sendToInbox(item: { organization: string; toAccount: string; kind: HubInboxKind; text: string; fromRoom?: string | null }, idempotencyKey: string): Promise<HubInboxItem>;
}

const MAX_TEXT = 8_000;
/** The same words the host uses (`plural.host.colleagues`), so both read alike on the other side. */
export const HANDOFF_AS_TASK = "Hand over your work on this so I can go on with it: the branch, whether it is pushed, what is done, what is left and how to check it.";

export type Sent = { ok: true; to: string; organization: string } | { ok: false; problem: "none" | "ambiguous" | "self" | "no_organization" | "refused"; detail?: string };

/**
 * `parsed.target` is looked for among the members of every organization of this account. One person sends, however many
 * organizations they share with the sender; two people of one name are not guessed between.
 */
export async function sendToColleague(hub: InboxHub, parsed: ParsedSend, fromRoom: string | null, key: string): Promise<Sent> {
  try {
    const organizations = await hub.organizations();
    if (organizations.length === 0) return { ok: false, problem: "no_organization" };
    const found: { organization: string; member: OrgMember }[] = [];
    let reason: "none" | "ambiguous" | "self" = "none";
    for (const view of organizations) {
      const asked = findColleague(parsed.target, await hub.members(view.organization.id), view.me.account_id);
      if (asked.ok) found.push({ organization: view.organization.id, member: asked.member });
      else if (asked.reason !== "none") reason = asked.reason;
    }
    if (new Set(found.map((item) => item.member.account_id)).size > 1) return { ok: false, problem: "ambiguous" };
    const [first] = found;
    if (first === undefined) return { ok: false, problem: reason };
    const item = { organization: first.organization, toAccount: first.member.account_id, kind: parsed.kind, text: parsed.text, ...(fromRoom === null ? {} : { fromRoom }) };
    try {
      await hub.sendToInbox(item, key);
    } catch (error) {
      // A hub older than the handoff kind refuses it; it goes as a task that says what it is, as the host does.
      if (parsed.kind !== "handoff" || !(error instanceof HubError) || error.status !== 422) throw error;
      await hub.sendToInbox({ ...item, kind: "task", text: `${HANDOFF_AS_TASK}\n\n${parsed.text}`.slice(0, MAX_TEXT) }, `${key}:task`);
    }
    return { ok: true, to: first.member.name, organization: first.organization };
  } catch (error) {
    // The hub refused, or did not answer at all: the sender is told, never left to think it went.
    return { ok: false, problem: "refused", detail: heard(error instanceof Error ? error.message : String(error)) };
  }
}
