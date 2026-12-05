// Sending work to a colleague from the composer (ADR 0026): who is meant, in which organization, and what the hub says.
import { findColleague, type HubInboxItem, type HubInboxKind, type OrganizationView, type OrgMember, type ParsedSend } from "@plural/client";

/** The part of the hub this needs, so a test can stand in for it. */
export interface InboxHub {
  organizations(): Promise<OrganizationView[]>;
  members(organization: string): Promise<OrgMember[]>;
  sendToInbox(item: { organization: string; toAccount: string; kind: HubInboxKind; text: string; fromRoom?: string | null }, idempotencyKey: string): Promise<HubInboxItem>;
}

export type Sent = { ok: true; to: string; organization: string } | { ok: false; problem: "none" | "ambiguous" | "self" | "no_organization" | "refused"; detail?: string };

/**
 * `parsed.target` is looked for among the members of every organization of this account. One match sends; the same
 * name in several organizations is not guessed at, the sender says which person with their account id.
 */
export async function sendToColleague(hub: InboxHub, parsed: ParsedSend, fromRoom: string | null, key: string): Promise<Sent> {
  const organizations = await hub.organizations();
  if (organizations.length === 0) return { ok: false, problem: "no_organization" };
  const found: { organization: string; member: OrgMember }[] = [];
  let reason: "none" | "ambiguous" | "self" = "none";
  for (const view of organizations) {
    const asked = findColleague(parsed.target, await hub.members(view.organization.id), view.me.account_id);
    if (asked.ok) found.push({ organization: view.organization.id, member: asked.member });
    else if (asked.reason !== "none") reason = asked.reason;
  }
  // The same account in two organizations is one person; two accounts with one name are not.
  const people = new Set(found.map((item) => item.member.account_id));
  if (people.size > 1 || found.length > 1) return { ok: false, problem: "ambiguous" };
  const [only] = found;
  if (only === undefined) return { ok: false, problem: reason };
  try {
    await hub.sendToInbox({ organization: only.organization, toAccount: only.member.account_id, kind: parsed.kind, text: parsed.text, ...(fromRoom === null ? {} : { fromRoom }) }, key);
  } catch (error) {
    return { ok: false, problem: "refused", detail: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, to: only.member.name, organization: only.organization };
}
