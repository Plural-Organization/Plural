// A page is told a folder's id and name, never its path (ADR 0022): its sessions must still be listed and continued.
import { beforeEach, expect, test, vi } from "vitest";
import { listSessions, rememberedSessions, rememberSessions, setReach, startRoom, withFolder } from "../src/state/rooms";

const row = (room: string, id: string, name: string) => ({ room, title: "t", folder: name, available: true, prompts: 1, people: 1, team: null, updated_at: "2026-10-01T00:00:00Z", running: false, project: { id, name } });
const started = { room: "r_new", guest_link: "g", host_link: "h", folder: "app", title: null, agent: "" };
const startCall = vi.fn(async () => started);
let rows = [row("r_1", "f_app", "app")];
let kind = "browser";
const resumeCall = vi.fn(async () => started);
const importCall = vi.fn(async () => started);
const relayCall = vi.fn(async (_room: string, open: boolean) => ({ ...started, guest_link: open ? "wss://relay/r_new?join=j" : "ws://here/r_new?join=j", host_link: open ? "wss://relay/r_new?token=t" : "ws://here/r_new?token=t", local_link: "ws://here/r_new?token=t" }));
const pickCall = vi.fn(async (): Promise<{ path: string; folder: string } | null> => null);
vi.mock("~/platform", () => ({ shell: () => ({ kind, pickFolder: pickCall }), daemon: () => ({ sessions: async () => rows, startRoom: startCall, resumeSession: resumeCall, openImport: importCall, setRoomRelay: relayCall }) }));
beforeEach(() => {
  kind = "browser";
  vi.clearAllMocks();
});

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

test("the desktop app starts its rooms off the relay; a shared one and a helper's say so themselves", async () => {
  kind = "desktop";
  rows = [row("r_1", "f_app", "app")];
  await listSessions();
  await startRoom("app", null);
  await startRoom("app", null, false, "ch_1");
  await startRoom("app", null, true);
  expect(startCall.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ relayOnRequest: true }, { channel: "ch_1" }, { local: true }]);
  await startRoom("app", "r_1");
  await startRoom("app", "r_1", false, "ch_1");
  expect(resumeCall.mock.calls.map((call: unknown[]) => call[1])).toEqual([{ relayOnRequest: true }, { channel: "ch_1", relayOnRequest: false }]);
});

test("another agent's session is continued where the person chose, as a new room is", async () => {
  kind = "desktop";
  await startRoom("app", "codex:c1", false, "ch_1", { audience: "hidden" });
  await startRoom("app", "claude-code:a1", false, undefined, { organization: "org_1" });
  expect(importCall.mock.calls).toEqual([
    ["codex:c1", { channel: "ch_1", audience: "hidden", relayOnRequest: false }],
    ["claude-code:a1", { organization: "org_1", relayOnRequest: true }],
  ]);
});

test("the app keeps its own way into a room when it is opened to others and closed again", async () => {
  kind = "desktop";
  startCall.mockResolvedValueOnce({ ...started, host_link: "ws://here/r_new?token=t", local_link: "ws://here/r_new?token=t" } as typeof started);
  const alone = await startRoom("app", null);
  expect(alone).toMatchObject({ hostLink: "ws://here/r_new?token=t", relayLink: null });
  expect(await setReach(alone, false)).toBe(alone);
  expect(relayCall).not.toHaveBeenCalled();

  const open = await setReach(alone, true);
  expect(open).toMatchObject({ hostLink: alone.hostLink, guestLink: "wss://relay/r_new?join=j", relayLink: "wss://relay/r_new?token=t" });
  expect(await setReach(open, true)).toBe(open);
  expect(relayCall).toHaveBeenCalledTimes(1);
  expect(await setReach(open, false)).toMatchObject({ hostLink: alone.hostLink, relayLink: null });
});

test("a host from before local links is on the relay, and so is the app", async () => {
  kind = "desktop";
  expect(await startRoom("app", null)).toMatchObject({ hostLink: "h", relayLink: "h" });
});

test("the desktop app remembers its sessions for its next start, none of them running", () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
  const session = { room: "r_1", title: "Fix the login", workspace: "/w", host_name: null, created_at: "", updated_at: "", prompts: 1, people: 1, forked_from: null, forked_before: null, running: true };
  kind = "desktop";
  rememberSessions([session]);
  expect(rememberedSessions()).toEqual([{ ...session, running: false }]);
  kept.set("plural.desktop.last.sessions", kept.get("plural.desktop.last.sessions")!.replace(/"version":"[^"]*"/, '"version":"0.0.1"'));
  expect(rememberedSessions()).toEqual([]);
  kept.set("plural.desktop.last.sessions", "not json");
  expect(rememberedSessions()).toEqual([]);
  // A browser asks a computer that may not be this person's alone, and keeps none of it.
  kind = "browser";
  kept.clear();
  rememberSessions([session]);
  expect(kept.size).toBe(0);
});

test("a folder the engine forgot is chosen again and the session starts there, or nothing starts", async () => {
  const start = (folder: string) => startRoom(folder, null);
  await expect(withFolder("/p/empty", start)).rejects.toThrow("Choose the folder again.");
  expect(startCall).not.toHaveBeenCalled();
  pickCall.mockResolvedValueOnce({ path: "/p/empty", folder: "f_new" });
  await withFolder("/p/empty", start);
  expect(startCall).toHaveBeenCalledWith("f_new", "", {});
  // Known from now on: no dialog the next time.
  pickCall.mockClear();
  await withFolder("/p/empty", start);
  expect(pickCall).not.toHaveBeenCalled();
});
