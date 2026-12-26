// The rooms this computer hosts and the sessions it keeps, as the screens know them, asked of the daemon through
// the shared client (ADR 0022). The screens name a folder by its path; the engine names it by an id that the
// person's own dialog or the engine's lists gave, which is kept here.
import { DaemonError, type ForeignSession, type RoomOptions, type SavedSession as Row, type SessionWorktree, type StartedRoom, type TaskWork, type TeamTask } from "@plural/client";
import { daemon, reason, shell, type Hosted, type SavedSession, type Worktree } from "~/platform";
import type { Catalog, Preset } from "~/platform";
import { choiceFor } from "@plural/client";
import { remember, remembered } from "~/lib/remembered";

/** The rooms the engine runs at once on one computer (`MAX_ROOMS` in its `daemon/rooms.py`), not counting a terminal's. */
export const MAX_ROOMS = 30;

// The folder ids the engine gave, by path. They last while the engine's daemon runs.
const ids = new Map<string, string>();
const used = new Map<string, number>();
// A folder as a session recorded it, to the same folder as the engine names it: they differ through a symlink.
const aliases = new Map<string, string>();

/** The engine's name for a folder the app remembered by another path, such as one through a symlink. */
export function canonicalFolder(path: string): string {
  return aliases.get(path) ?? path;
}

export function rememberFolderId(path: string, id: string): void {
  ids.set(path, id);
}

/** A worktree as the lists show it, its repository learnt as a folder a session can start in. */
function toWorktree(found: SessionWorktree | undefined): { worktree?: Worktree } {
  if (found === undefined) return {};
  const repo = found.repo.path ?? found.repo.name;
  ids.set(repo, found.repo.id);
  return { worktree: { branch: found.branch, base: found.base, repo, ...(found.task === undefined ? {} : { task: found.task }) } };
}

/** The folder a session is listed under: its own, or for one in a worktree the repository's. */
export function listedUnder(entry: { worktree?: Worktree }, folder: string): string {
  return entry.worktree?.repo ?? folder;
}

export function toHosted(room: StartedRoom, fallbackFolder = ""): Hosted {
  const path = room.project?.path;
  if (path !== undefined) ids.set(path, room.project?.id ?? "");
  // A page knows the folder by its name only. An id already learnt for that name is kept.
  else if (room.project !== undefined && !ids.has(room.project.name)) ids.set(room.project.name, room.project.id);
  return {
    room: room.room,
    folder: path ?? (fallbackFolder === "" ? room.folder : fallbackFolder),
    ...linksOf(room),
    note: room.notes && room.notes.length > 0 ? room.notes.join(" ") : null,
    external: room.external === true,
    ...(room.organization === undefined ? {} : { organization: room.organization }),
    ...toWorktree(room.worktree),
  };
}

// A browser page stays on the relay: not every browser lets an https page open a socket to this computer.
const desktop = (): boolean => shell().kind === "desktop";

function linksOf(room: StartedRoom): Pick<Hosted, "hostLink" | "guestLink" | "relayLink"> {
  const here = room.local_link ?? "";
  return { hostLink: here !== "" && desktop() ? here : room.host_link, guestLink: room.guest_link, relayLink: room.host_link === here ? null : room.host_link };
}

/** Opens a running room to people on other computers, or closes it to them. Answers the room with its links as they are now. */
export async function setReach(room: Hosted, open: boolean): Promise<Hosted> {
  if ((room.relayLink !== null) === open) return room;
  const { guestLink, relayLink } = linksOf(await daemon().setRoomRelay(room.room, open));
  // The way this app came in still works, so the open session is not connected anew.
  return { ...room, guestLink, relayLink };
}

export async function listHosted(): Promise<Hosted[]> {
  return ((await daemon().rooms()) ?? []).map((room) => toHosted(room));
}

function toSession(row: Row): SavedSession {
  if (row.project?.path !== undefined) {
    ids.set(row.project.path, row.project.id);
    if (row.workspace != null && row.workspace !== row.project.path) aliases.set(row.workspace, row.project.path);
  }
  return {
    room: row.room,
    title: row.title,
    ...(row.asked ? { asked: row.asked } : {}),
    // The daemon's own name for the folder (symlinks resolved) when it is there, so a session and a room in it agree.
    // A page is told no path (ADR 0022): there the folder's name stands for it, as in a room it hosts.
    workspace: row.project?.path ?? row.workspace ?? row.project?.name ?? null,
    host_name: row.host_name ?? null,
    created_at: row.created_at ?? row.updated_at,
    updated_at: row.updated_at,
    prompts: row.prompts,
    people: row.people,
    forked_from: row.forked_from ?? null,
    forked_before: row.forked_before ?? null,
    ...(row.project === undefined ? {} : { project: row.project }),
    ...toWorktree(row.worktree),
    running: row.running,
    ...(row.shared === undefined ? {} : { shared: row.shared }),
    ...(row.organization == null ? {} : { organization: row.organization }),
  };
}

// shortcut: two folders of one name share a group on a page, and a new session there asks which one is meant;
// give pages a lasting folder id from the daemon when that gets in the way.
function learnNames(rows: Row[]): void {
  const named = new Map<string, string>();
  for (const { project } of rows) {
    if (project === undefined || project.path !== undefined) continue;
    const before = named.get(project.name);
    named.set(project.name, before === undefined || before === project.id ? project.id : "");
  }
  for (const [name, id] of named) ids.set(name, id);
}

export async function listSessions(): Promise<SavedSession[]> {
  const rows = (await daemon().sessions()) ?? [];
  learnNames(rows);
  return rows.map(toSession);
}

/** The sessions shown last. None runs until the engine says so. */
export const rememberedSessions = (): SavedSession[] => remembered<SavedSession[]>("sessions") ?? [];

export function rememberSessions(sessions: readonly SavedSession[]): void {
  remember("sessions", sessions.slice(0, 200).map((session) => ({ ...session, running: false })));
}

/** Claude Code's and Codex's sessions on this computer, to continue here; empty from an older daemon. */
export async function listForeign(): Promise<ForeignSession[]> {
  const rows = (await daemon().imports()) ?? [];
  for (const row of rows) if (row.project.path !== undefined) ids.set(row.project.path, row.project.id);
  return rows;
}

/** Every other agent's session that worked in one folder this app knows, however old. */
export async function listForeignIn(folder: string): Promise<ForeignSession[]> {
  const id = ids.get(folder);
  if (id === undefined || id === "") return [];
  return (await daemon().imports(id)) ?? [];
}

/** One of them by its id, as a link names it; null when it is not on this computer. */
export const foreignOf = (id: string): Promise<ForeignSession | null> => daemon().importOf(id);

/** Another agent's session, not a Plural one: its id names the agent ("codex:…"), a room's starts "r_". */
export const isForeign = (id: string): boolean => /^(claude-code|codex|pi):/.test(id);

/** Throws when this computer's host cannot share a room in a channel, before anything is stopped or chosen. */
export const requireSharing = (): Promise<void> => daemon().requireSharing();

/** Whether this computer's host can limit who sees a room, and keep a private one under an organization. */
export const takesAudience = async (): Promise<boolean> => (await daemon().status())?.audience === true;

async function folderId(folder: string): Promise<string> {
  // A remembered session names a folder the engine has not named yet: its list does.
  if (!ids.has(folder)) await listSessions();
  const id = ids.get(folder);
  if (id === undefined || id === "") throw new DaemonError(400, "unknown_folder", "Choose the folder again.");
  return id;
}

/** Takes a team's task as it was read, and starts its room in a worktree of the clone in `folder` (ADR 0057, 0058). */
export async function takeTaskIn(folder: string, task: TeamTask, over = false): Promise<{ room: Hosted; task: TeamTask }> {
  const taken = await daemon().takeTask(task.id, { folder: await folderId(folder), textVersion: task.text_version, relayOnRequest: true, over });
  return { room: toHosted(taken, folder), task: taken.task };
}

/** Fetches a colleague's work into the clone in `folder`, to be read (ADR 0060). */
export const readTaskIn = async (folder: string, task: TeamTask): Promise<TaskWork> => daemon().taskWork(task.id, await folderId(folder));

/**
 * A new room in `folder`, or the saved session `resume` continued. With `local` the room stays on this
 * computer, which a helper's private work needs; with `channel` it is shared there, a saved session
 * with its past. Any other room started from the desktop app is off the relay until it is shared. A new
 * room's folder must be one the engine named. `place` says who sees a new shared room, or which
 * organization a new private one belongs to, and whether a new one works in a worktree of its own.
 */
export async function startRoom(folder: string, resume: string | null, local = false, channel?: string, place: Pick<RoomOptions, "audience" | "organization" | "worktree"> = {}): Promise<Hosted> {
  const relayOnRequest = desktop() && !local && channel === undefined;
  if (resume !== null) {
    // A session that is continued works where it worked.
    const { worktree: _, ...kept } = place;
    const options = { ...(channel === undefined ? {} : { channel }), ...kept, relayOnRequest };
    return toHosted(await (isForeign(resume) ? daemon().openImport(resume, options) : daemon().resumeSession(resume, options)), folder);
  }
  const id = await folderId(folder);
  return toHosted(await daemon().startRoom(id, "", { ...(local ? { local: true } : {}), ...(relayOnRequest ? { relayOnRequest } : {}), ...(channel === undefined ? {} : { channel }), ...place }), folder);
}

/**
 * `start` in a folder, and once more where the person chooses it again: the engine forgets the folders it named when
 * it restarts, and names again only those with sessions in them. Closing the dialog leaves the refusal as it was.
 */
export async function withFolder<T>(folder: string, start: (folder: string) => Promise<T>): Promise<T> {
  try {
    return await start(folder);
  } catch (error) {
    if (!(error instanceof DaemonError && error.code === "unknown_folder")) throw error;
    const picked = await shell().pickFolder();
    if (picked === null) throw error;
    rememberFolderId(picked.path, picked.folder);
    return start(picked.path);
  }
}

/** A room this app can end: not one a terminal hosts. */
export async function stopRoom(room: Hosted): Promise<void> {
  if (room.external) return;
  try {
    await daemon().stopRoom(room.room);
  } catch (error) {
    // One the engine does not run is stopped already, as after the engine restarted: "Start again" goes on to start it.
    if (!(error instanceof DaemonError && error.code === "no_room")) throw error;
  }
}

export function touch(room: string): void {
  used.set(room, Date.now());
}

/** Whether this person has had it on screen since the app started. */
export const wasOpened = (room: string): boolean => used.has(room);

/** The rooms to end so one more fits, the ones looked at longest ago first; never `keep`, never a terminal's. */
export function roomsToEnd(hosted: readonly Hosted[], keep: string | null): Hosted[] {
  const mine = hosted.filter((room) => !room.external);
  return mine
    .filter((room) => room.room !== keep)
    .sort((a, b) => (used.get(a.room) ?? 0) - (used.get(b.room) ?? 0))
    .slice(0, Math.max(0, mine.length - MAX_ROOMS + 1));
}

// A session that ended while the person was deciding is already out of the way; one that would not
// stop is left running rather than cost the room they asked for.
async function endRooms(rooms: readonly Hosted[]): Promise<void> {
  for (const old of rooms) await stopRoom(old).catch((error: unknown) => console.warn("session not ended", old.room, error));
}

/**
 * Starts a room, ending another only when the person says so: a session someone may be working in is
 * never stopped behind their back. `ask` names the sessions that would end and answers yes or no; a no
 * starts nothing and returns null. The engine has no place until they have ended, so they end first.
 */
export async function startMakingRoom<T = Hosted>(hosted: readonly Hosted[], keep: string | null, ask: (ending: Hosted[]) => Promise<boolean>, begin: () => Promise<T>): Promise<T | null> {
  const ending = roomsToEnd(hosted, keep);
  if (ending.length > 0) {
    if (!(await ask(ending))) return null;
    await endRooms(ending);
  }
  return begin();
}

export function deleteSession(room: string): Promise<void> {
  return daemon().deleteSession(room);
}

/** Switches the agent of a running room, as the model picker does. */
/** `effort` null keeps what the provider was last set to; "" goes back to its own default. */
export async function setRoomAgent(room: string, catalog: Catalog, preset: Preset, model: string | null, effort: string | null): Promise<{ ok: boolean; error?: string }> {
  const base = choiceFor(preset, catalog.current);
  try {
    await daemon().setRoomAgent(room, {
      ...base,
      ...(model ? { model } : null),
      // A daemon that lists no efforts may be one that refuses the field.
      ...(effort !== null && preset.efforts?.length ? { effort } : null),
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: reason(error) };
  }
}
