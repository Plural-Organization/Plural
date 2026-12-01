import type { Pairing } from "@plural/client";
import { track } from "./analytics";
import { createTicket } from "./accounts";
import type { AgentChoice } from "./agent";

// The Plural program on this computer, which starts rooms for this page (`plural daemon`).
export const DAEMON_URL: string = ((import.meta.env.VITE_DAEMON_URL as string | undefined) ?? "http://127.0.0.1:47831").replace(/\/+$/, "");

export interface DaemonStatus {
  version: string;
  linked: boolean;
}

// A folder this computer works in, as the daemon names it for this page: an id to start a room in it again, and
// its name. Never its path.
export interface Project {
  id: string;
  name: string;
}

export interface StartedRoom {
  room: string;
  guest_link: string;
  host_link: string;
  folder: string;
  title: string | null;
  agent: string;
  /** The folder it works in; an older daemon leaves it out. */
  project?: Project;
  /** Set when the room was taken over: how this computer's folder differs from the old host's. */
  notes?: string[];
}

export interface PickedFolder {
  folder: string;
  name: string;
}

export class DaemonError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly linkedEmail: string | null = null,
    readonly reason: string | null = null,
  ) {
    super(message);
  }
}

// Whether a daemon answers. A page the browser keeps from reaching it looks the same as no daemon,
// so the caller says both in one sentence.
export async function daemonStatus(base: string = DAEMON_URL): Promise<DaemonStatus | null> {
  try {
    const response = await fetch(`${base}/v1/status`);
    if (!response.ok) {
      return null;
    }
    const body = (await response.json()) as { daemon?: boolean; version?: string; linked?: boolean };
    return body.daemon === true ? { version: body.version ?? "", linked: body.linked === true } : null;
  } catch {
    return null;
  }
}

const REASONS: Record<string, string> = {
  no_session: "This computer no longer has that session.",
  folder_missing: "The folder this session worked in is gone, so it cannot be continued here.",
  unknown_team: "This computer is not in the team this session belongs to.",
  no_ticket: "Sign in again, then retry.",
  ticket_used: "Try again.",
  not_linked: "Plural on this computer is not signed in. Run plural login.",
  no_folder_dialog: "This computer cannot show a folder dialog. Start the room from the terminal instead.",
  too_many_rooms: "Too many rooms are open on this computer. Close one first.",
  unknown_folder: "Choose the folder again.",
  bad_relay: "That relay address is not valid.",
  agent_not_ready: "That agent is not ready yet. Finish its setup first.",
  denied: "That was not allowed on the computer.",
  remote_off: "Turn remote access on first.",
  bad_link: "This page cannot take the host over from this link. Reload the room and try again.",
};

export function daemonMessage(error: DaemonError, signedInAs: string | null = null): string {
  if (error.code === "bad_ticket") {
    // A ticket the computer cannot verify was signed by another accounts service than the one it is
    // linked to; that is not an expired sign-in and signing in again does not help.
    return error.reason === "expired" ? "Your sign-in expired. Try again." : "Plural on this computer is linked through a different Plural accounts service than this page uses. Run plural login again against the same one.";
  }
  if (error.code === "wrong_account") {
    const linked = error.linkedEmail ?? "another account";
    return signedInAs === null ? `Plural on this computer belongs to ${linked}.` : `Plural on this computer belongs to ${linked}, and you are signed in as ${signedInAs}.`;
  }
  return REASONS[error.code] ?? error.message;
}

// Every call carries its own ticket: the daemon accepts each one once.
export async function ask<T>(path: string, init: RequestInit = {}, base: string = DAEMON_URL): Promise<T> {
  const { ticket } = await createTicket();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), authorization: `Bearer ${ticket}` },
    });
  } catch {
    throw new DaemonError(0, "unreachable", "Plural on this computer cannot be reached.");
  }
  if (response.status === 204) {
    return undefined as T;
  }
  const body = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string; linked_email?: string; reason?: string } } & Record<string, unknown>;
  if (!response.ok) {
    throw new DaemonError(response.status, body.error?.code ?? "failed", body.error?.message ?? "Something went wrong.", body.error?.linked_email ?? null, body.error?.reason ?? null);
  }
  return body as T;
}

// The person chooses in the operating system's own dialog; null when they close it.
export async function pickFolder(base?: string): Promise<PickedFolder | null> {
  const picked = await ask<{ folder: string | null; name?: string }>("/v1/folders/pick", { method: "POST" }, base);
  return picked.folder === null ? null : { folder: picked.folder, name: picked.name ?? "" };
}

export interface RoomOptions {
  /** The provider and model the person chose; the key is never sent, the daemon holds it. */
  agent?: AgentChoice;
  /** The relay to go through: empty for the Plural relay. Left out: the one this computer uses. */
  relay?: string;
  /** One of this computer's teams to show the room to; it then runs on that team's relay. */
  team?: string;
}

export interface ComputerTeam {
  id: string;
  name: string;
  role: "owner" | "member";
  relay: string;
}

// The teams this computer is in, after it asked the relays for the account's. An older daemon
// has none to offer: null.
export async function computerTeams(base?: string): Promise<ComputerTeam[] | null> {
  try {
    return (await ask<{ teams: ComputerTeam[] }>("/v1/teams", {}, base)).teams;
  } catch (error) {
    if (error instanceof DaemonError && error.status === 404) return null;
    throw error;
  }
}

export function startRoom(folder: string, title: string, options: RoomOptions = {}, base?: string): Promise<StartedRoom> {
  const body = { folder, title: title.trim() === "" ? null : title.trim(), ...(options.agent === undefined ? {} : { agent: options.agent }), ...(options.relay === undefined ? {} : { relay: options.relay.trim() }), ...(options.team === undefined ? {} : { team: options.team }) };
  return ask<StartedRoom>("/v1/rooms", { method: "POST", body: JSON.stringify(body) }, base).then((room) => {
    track("room_started", { resumed: false });
    return room;
  });
}

// The host of a room was offered to this person: start a host here that takes it over, from their own link to the
// room, in a folder they picked. It waits for the old host's agent to be idle, so it can take minutes.
export function takeOverRoom(folder: string, link: string, base?: string): Promise<StartedRoom> {
  return ask<StartedRoom>("/v1/rooms/takeover", { method: "POST", body: JSON.stringify({ folder, link }) }, base);
}

// A session this computer keeps after its host stopped, which the person can pick up again.
export interface SavedSession {
  room: string;
  title: string;
  /** The folder's name only, never its path. */
  folder: string | null;
  /** False when the folder it worked in is gone, so it cannot be continued here. */
  available: boolean;
  prompts: number;
  people: number;
  team: string | null;
  updated_at: string;
  /** Already running on this computer; continuing it opens it again. */
  running: boolean;
  /** The folder it works in, when that folder is still there; an older daemon leaves it out. */
  project?: Project;
}

// The sessions this computer keeps, newest first. An older daemon has no list to offer: null.
export async function computerSessions(base?: string): Promise<SavedSession[] | null> {
  try {
    return (await ask<{ sessions: SavedSession[] }>("/v1/sessions", {}, base)).sessions;
  } catch (error) {
    if (error instanceof DaemonError && error.status === 404) return null;
    throw error;
  }
}

// The rooms hosts on this computer serve right now. An older daemon has no list: null.
export async function computerRooms(base?: string): Promise<StartedRoom[] | null> {
  try {
    return (await ask<{ rooms: StartedRoom[] }>("/v1/rooms", {}, base)).rooms;
  } catch (error) {
    if (error instanceof DaemonError && error.status === 404) return null;
    throw error;
  }
}

// The same history, in the folder it worked in, on this computer's relay or its team's.
export function resumeSession(room: string, base?: string): Promise<StartedRoom> {
  return ask<StartedRoom>(`/v1/sessions/${encodeURIComponent(room)}/resume`, { method: "POST" }, base).then((resumed) => {
    track("room_started", { resumed: true });
    return resumed;
  });
}

// What this computer starts rooms with when the page says nothing.
export async function roomDefaults(base?: string): Promise<{ relay: string }> {
  const found = await ask<{ relay: string | null }>("/v1/settings", {}, base);
  return { relay: found.relay ?? "" };
}

export interface RemoteStatus {
  enabled: boolean;
  /** Whether the computer is on the relay right now. */
  connected: boolean;
  computer: string;
  devices: { key: string; name: string; added_at: string }[];
  projects: { id: string; name: string; path: string }[];
}

// Remote access of this computer (ADR 0020). An older daemon has none: null. Whatever widens access
// also waits for a yes in the computer's own dialog.
export async function remoteStatus(base?: string): Promise<RemoteStatus | null> {
  try {
    return await ask<RemoteStatus>("/v1/remote", {}, base);
  } catch (error) {
    if (error instanceof DaemonError && error.status === 404) return null;
    throw error;
  }
}

export function setRemote(enabled: boolean, base?: string): Promise<void> {
  return ask<void>("/v1/remote", { method: "PUT", body: JSON.stringify({ enabled }) }, base);
}

export async function shareProject(folder: string, base?: string): Promise<void> {
  await ask("/v1/remote/projects", { method: "POST", body: JSON.stringify({ folder }) }, base);
}

export function unshareProject(id: string, base?: string): Promise<void> {
  return ask<void>(`/v1/remote/projects/${encodeURIComponent(id)}`, { method: "DELETE" }, base);
}

export function openPairing(base?: string): Promise<Pairing> {
  return ask<Pairing>("/v1/remote/pair", { method: "POST" }, base);
}

export function revokeDevice(key: string, base?: string): Promise<void> {
  return ask<void>(`/v1/remote/devices/${encodeURIComponent(key)}`, { method: "DELETE" }, base);
}

// Why an address cannot be a relay, or null. Empty means the Plural relay.
export function relayProblem(value: string): string | null {
  const text = value.trim();
  if (text === "") return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "That is not an address. Use wss://relay.example.com";
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") return "A relay address starts with wss:// (or ws:// on a private network)";
  if (url.hostname === "" || url.username !== "" || url.password !== "") return "A relay address needs a host and no password";
  return null;
}
