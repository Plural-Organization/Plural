import type { Project, SavedSession, StartedRoom } from "./daemon";

// One session of a project, as the list on the left shows it.
export interface Thread {
  room: string;
  title: string;
  updatedAt: string;
  /** A host serves it now: its link opens it, nothing has to start. */
  hostLink: string | null;
}

export interface ProjectGroup extends Project {
  threads: Thread[];
}

// A session that never got a prompt has no title of its own.
export function threadTitle(title: string | null | undefined): string {
  return !title || title.startsWith("(no prompt") ? "New session" : title;
}

// The computer's sessions and running rooms, by the folder they work in, the most recently used folder first and
// each folder's newest session first. A session whose folder is gone has no project and is left out.
export function groupProjects(sessions: SavedSession[], rooms: StartedRoom[], now: string = new Date().toISOString()): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  const group = (project: Project) => {
    let found = groups.get(project.id);
    if (found === undefined) {
      found = { ...project, threads: [] };
      groups.set(project.id, found);
    }
    return found;
  };
  const live = new Map(rooms.map((room) => [room.room, room]));
  for (const session of sessions) {
    if (session.project === undefined) continue;
    group(session.project).threads.push({
      room: session.room,
      title: threadTitle(session.title),
      updatedAt: session.updated_at,
      hostLink: live.get(session.room)?.host_link ?? null,
    });
  }
  // A room that has just started may not be a kept session yet.
  for (const room of rooms) {
    if (room.project === undefined) continue;
    const threads = group(room.project).threads;
    if (!threads.some((thread) => thread.room === room.room)) {
      threads.push({ room: room.room, title: threadTitle(room.title), updatedAt: now, hostLink: room.host_link });
    }
  }
  const latest = (item: ProjectGroup) => item.threads.reduce((max, thread) => (thread.updatedAt > max ? thread.updatedAt : max), "");
  for (const item of groups.values()) item.threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [...groups.values()].sort((a, b) => latest(b).localeCompare(latest(a)));
}
