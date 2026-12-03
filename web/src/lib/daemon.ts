import { createDaemon, fetchTransport, type DaemonStatus, type Pairing } from "@plural/client";
import { track } from "./analytics";
import { createTicket } from "./accounts";

// The calls themselves live in `@plural/client` (`createDaemon`), shared with the desktop app (ADR 0022). What
// is here is what only this page does: where the daemon is, a ticket of its own for every call (the daemon
// accepts each once), and the page's analytics.
export { DaemonError, daemonMessage } from "@plural/client";
export type { ComputerTeam, DaemonProject as Project, DaemonStatus, PickedFolder, RemoteStatus, RoomOptions, SavedSession, StartedRoom } from "@plural/client";

import type { ComputerTeam, PickedFolder, RemoteStatus, RoomOptions, SavedSession, StartedRoom } from "@plural/client";

// The Plural program on this computer, which starts rooms for this page (`plural daemon`).
export const DAEMON_URL: string = ((import.meta.env.VITE_DAEMON_URL as string | undefined) ?? "http://127.0.0.1:47831").replace(/\/+$/, "");

/** The daemon at `base`, asked with a fresh ticket for every call. */
export function daemonAt(base: string = DAEMON_URL) {
  return createDaemon(fetchTransport({ base, headers: async () => ({ authorization: `Bearer ${(await createTicket()).ticket}` }) }));
}

// Whether a daemon answers. A page the browser keeps from reaching it looks the same as no daemon,
// so the caller says both in one sentence. It needs no ticket.
export function daemonStatus(base: string = DAEMON_URL): Promise<DaemonStatus | null> {
  return createDaemon(fetchTransport({ base })).status();
}

// The person chooses in the operating system's own dialog; null when they close it.
export function pickFolder(base?: string): Promise<PickedFolder | null> {
  return daemonAt(base).pickFolder();
}

// The teams this computer is in, after it asked the relays for the account's. An older daemon
// has none to offer: null.
export function computerTeams(base?: string): Promise<ComputerTeam[] | null> {
  return daemonAt(base).teams();
}

export function startRoom(folder: string, title: string, options: RoomOptions = {}, base?: string): Promise<StartedRoom> {
  return daemonAt(base)
    .startRoom(folder, title, options)
    .then((room) => {
      track("room_started", { resumed: false });
      return room;
    });
}

// The host of a room was offered to this person: start a host here that takes it over, from their own link to the
// room, in a folder they picked. It waits for the old host's agent to be idle, so it can take minutes.
export function takeOverRoom(folder: string, link: string, base?: string): Promise<StartedRoom> {
  return daemonAt(base).takeOverRoom(folder, link);
}

// The sessions this computer keeps, newest first. An older daemon has no list to offer: null.
export function computerSessions(base?: string): Promise<SavedSession[] | null> {
  return daemonAt(base).sessions();
}

// The rooms hosts on this computer serve right now. An older daemon has no list: null.
export function computerRooms(base?: string): Promise<StartedRoom[] | null> {
  return daemonAt(base).rooms();
}

// The same history, in the folder it worked in, on this computer's relay or its team's.
export function resumeSession(room: string, base?: string): Promise<StartedRoom> {
  return daemonAt(base)
    .resumeSession(room)
    .then((resumed) => {
      track("room_started", { resumed: true });
      return resumed;
    });
}

// What this computer starts rooms with when the page says nothing.
export function roomDefaults(base?: string): Promise<{ relay: string }> {
  return daemonAt(base).settings();
}

// Remote access of this computer (ADR 0020). An older daemon has none: null. Whatever widens access
// also waits for a yes in the computer's own dialog.
export function remoteStatus(base?: string): Promise<RemoteStatus | null> {
  return daemonAt(base).remoteStatus();
}

export function setRemote(enabled: boolean, base?: string): Promise<void> {
  return daemonAt(base).setRemote(enabled);
}

export async function shareProject(folder: string, base?: string): Promise<void> {
  await daemonAt(base).shareProject(folder);
}

export function unshareProject(id: string, base?: string): Promise<void> {
  return daemonAt(base).unshareProject(id);
}

export function openPairing(base?: string): Promise<Pairing> {
  return daemonAt(base).openPairing();
}

export function revokeDevice(key: string, base?: string): Promise<void> {
  return daemonAt(base).revokeDevice(key);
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
