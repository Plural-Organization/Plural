// Which of the app's calls to the hub and to the engine are something a person did in their organization, for usage
// data. The rows name a kind of call; nothing of the call itself is told, no address, name or text. Calls the app
// makes by itself (reading, presence, a room's pass) have no row.
import { TEAM_ACTIONS, type TeamArea } from "./analytics-schema";

export interface TeamAction {
  area: TeamArea;
  action: string;
}

interface Asked {
  method: string;
  path: string;
  body?: unknown;
}

/** `null` for the action: it is the call's own `verb`, when that is one of the area's. */
const ROWS: readonly (readonly [call: string, area: TeamArea, action: string | null])[] = [
  ["POST orgs", "organization", "created"],
  ["POST invites/*/accept", "organization", "joined"],
  ["POST orgs/*/invites", "organization", "invited"],
  ["POST orgs/*/channels", "organization", "channel_created"],
  ["POST channels/*/rooms/*/requests", "organization", "room_asked"],
  ["POST orgs/*/billing/checkout", "organization", "checkout_opened"],
  ["POST channels/*/messages", "chat", "message_sent"],
  ["POST topics/*/messages", "chat", "message_sent"],
  ["POST channels/*/topics", "chat", "topic_created"],
  ["POST messages/*/reactions", "chat", "reacted"],
  ["POST orgs/*/conversations", "chat", "direct_opened"],
  ["POST orgs/*/context", "context", "page_created"],
  ["POST channels/*/context", "context", "page_created"],
  ["PATCH context/*", "context", "page_edited"],
  ["POST channels/*/tasks", "tasks", "created"],
  ["PATCH tasks/*", "tasks", "edited"],
  ["POST tasks/*/files", "tasks", "file_added"],
  ["PUT channels/*/watches", "tasks", "events_on"],
  ["POST tasks/*/actions", "tasks", null],
  ["POST tasks/*/take", "tasks", "take"],
  ["POST tasks/*/remarks", "tasks", "remarked"],
  ["POST sessions/*/review", "tasks", "sent_for_review"],
  ["POST sessions/*/task-handover", "tasks", "hand_over"],
  ["POST channels/*/files", "files", "added"],
  ["POST files/*/versions", "files", "version_added"],
  ["POST files/*/notes", "files", "note_added"],
  ["POST inbox/items", "inbox", "sent"],
  ["POST inbox/items/*/actions", "inbox", null],
  ["POST orgs/*/connectors", "tools", "connector_added"],
  ["POST orgs/*/skills", "tools", "skill_added"],
  ["POST channels/*/skills", "tools", "skill_added"],
  ["POST channels/*/rooms/*/skills", "tools", "skill_added"],
];
const CALLS = ROWS.map(([call, area, action]) => ({ call: new RegExp(`^${call.replaceAll("*", "[^/?]+")}$`), area, action }));

export function teamAction({ method, path, body }: Asked): TeamAction | null {
  const call = `${method} ${path.replace(/^\/v1\/(hub\/)?/, "")}`;
  const found = CALLS.find((row) => row.call.test(call));
  if (found === undefined) return null;
  const { area, action } = found;
  if (action !== null) return { area, action };
  const verb = typeof body === "object" && body !== null ? (body as { verb?: unknown }).verb : undefined;
  return typeof verb === "string" && (TEAM_ACTIONS[area] as readonly string[]).includes(verb) ? { area, action: verb } : null;
}
