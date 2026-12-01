import { describe, expect, test } from "vitest";
import type { SavedSession, StartedRoom } from "./daemon";
import { groupProjects } from "./projects";

const web = { id: "f_web", name: "web" };
const api = { id: "f_api", name: "api" };

function session(room: string, updated: string, project?: { id: string; name: string }, title = "Fix"): SavedSession {
  return { room, title, folder: project?.name ?? null, available: project !== undefined, prompts: 1, people: 1, team: null, updated_at: updated, running: false, ...(project ? { project } : {}) };
}

function room(id: string, project: { id: string; name: string }): StartedRoom {
  return { room: id, guest_link: `wss://r/${id}?join=x`, host_link: `wss://r/${id}?token=t`, folder: project.name, title: null, agent: "", project };
}

describe("projects", () => {
  test("group sessions by folder, the most recent folder and session first", () => {
    const groups = groupProjects([session("r_1", "2026-11-01", web), session("r_2", "2026-11-03", api), session("r_3", "2026-11-02", web, "(no prompt yet)")], []);
    expect(groups.map((group) => group.name)).toEqual(["api", "web"]);
    expect(groups[1]!.threads.map((thread) => [thread.room, thread.title])).toEqual([["r_3", "New session"], ["r_1", "Fix"]]);
  });

  test("leave out a session whose folder is gone", () => {
    expect(groupProjects([session("r_1", "2026-11-01")], [])).toEqual([]);
  });

  test("open a running session by its link, and list a room that is not kept yet", () => {
    const groups = groupProjects([session("r_1", "2026-11-01", web)], [room("r_1", web), room("r_new", web)], "2026-11-05");
    expect(groups[0]!.threads.map((thread) => [thread.room, thread.hostLink])).toEqual([
      ["r_new", "wss://r/r_new?token=t"],
      ["r_1", "wss://r/r_1?token=t"],
    ]);
  });
});
