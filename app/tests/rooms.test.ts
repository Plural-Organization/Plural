// A page is told a folder's id and name, never its path (ADR 0022): its sessions must still be listed and continued.
import { expect, test, vi } from "vitest";
import { listSessions, startRoom } from "../src/state/rooms";

const row = (room: string, id: string, name: string) => ({ room, title: "t", folder: name, available: true, prompts: 1, people: 1, team: null, updated_at: "2026-10-01T00:00:00Z", running: false, project: { id, name } });
const started = { room: "r_new", guest_link: "g", host_link: "h", folder: "app", title: null, agent: "" };
const startCall = vi.fn(async () => started);
let rows = [row("r_1", "f_app", "app")];
vi.mock("~/platform", () => ({ daemon: () => ({ sessions: async () => rows, startRoom: startCall }) }));

test("a page lists its saved sessions under the folder's name and starts a new one there", async () => {
  expect((await listSessions()).map((session) => session.workspace)).toEqual(["app"]);
  await startRoom("app", null);
  expect(startCall).toHaveBeenCalledWith("f_app", "", {});
});

test("two folders of one name are not guessed between", async () => {
  rows = [row("r_1", "f_one", "app"), row("r_2", "f_two", "app")];
  await listSessions();
  await expect(startRoom("app", null)).rejects.toThrow("Choose the folder again.");
});
