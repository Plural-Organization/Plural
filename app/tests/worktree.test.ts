// A session in a worktree is listed under the repository it was cut from, not under its own folder (ADR 0044).
import { expect, test, vi } from "vitest";
import { discardText, standingText } from "../src/components/details/WorktreeBar";
import { listedUnder, listHosted, startRoom } from "../src/state/rooms";

const started = { room: "r_wt", guest_link: "g", host_link: "h", folder: "shop-1a2b3c4d", title: null, agent: "" };
const listed = { ...started, project: { id: "f_wt", name: "shop-1a2b3c4d", path: "/state/worktrees/shop-1a2b3c4d" }, worktree: { branch: "plural/1a2b3c4d", base: "main", repo: { id: "f_shop", name: "shop", path: "/code/shop" } } };
const startCall = vi.fn(async (..._args: unknown[]) => started);
vi.mock("~/platform", () => ({ shell: () => ({ kind: "desktop" }), daemon: () => ({ rooms: async () => [listed], startRoom: startCall }), reason: String }));
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key])) }));

test("it works in its own folder and is listed under its repository", async () => {
  const [room] = await listHosted();
  expect(room!.folder).toBe("/state/worktrees/shop-1a2b3c4d");
  expect(room!.worktree).toEqual({ branch: "plural/1a2b3c4d", base: "main", repo: "/code/shop" });
  expect(listedUnder(room!, room!.folder)).toBe("/code/shop");
  expect(listedUnder({}, "/code/other")).toBe("/code/other");
});

test("another session starts in the repository the list named, in a worktree when asked", async () => {
  await listHosted();
  await startRoom("/code/shop", null, false, undefined, { worktree: true });
  expect(startCall).toHaveBeenLastCalledWith("f_shop", "", { relayOnRequest: true, worktree: true });
});

test("a task's work that is on its branch already is said to be sent", () => {
  const at = { branch: "plural/t1", base: "main", ahead: 2, dirty: false, gone: false, task: "tsk_1" };
  expect(standingText({ ...at, sent: true })).toBe("All of it is sent for review");
  expect(standingText({ ...at, sent: true }, false)).toBe("All of it is pushed");
  expect(standingText({ ...at, sent: false })).toBe("2 commits ahead of main");
});

test("what there is to merge is said in words", () => {
  const at = (ahead: number, dirty: boolean, gone = false) => standingText({ branch: "plural/x", base: "main", ahead, dirty, gone });
  expect(at(0, false)).toBe("From main. Nothing to merge yet");
  expect(at(0, true)).toBe("Changes not committed yet");
  expect(at(1, false)).toBe("1 commit ahead of main");
  expect(at(3, true)).toBe("3 commits and changes not committed yet");
  expect(at(0, false, true)).toBe("Its folder is gone");
  expect(at(2, false, true)).toBe("Its folder is gone. 2 commits left on its branch");
});

test("discarding warns unless there is surely nothing to lose", () => {
  const at = (over: object) => discardText({ branch: "plural/x", base: "main", ahead: 0, dirty: false, gone: false, ...over });
  const warning = "This can't be undone.";
  expect(at({})).not.toContain(warning);
  expect(at({ gone: true })).not.toContain(warning);
  expect(at({ ahead: 2 })).toContain("2 commits ahead of main on plural/x will be deleted");
  expect(at({ ahead: 2, gone: true })).toContain("2 commits ahead of main on plural/x will be deleted");
  // The base is gone, or git could not say.
  expect(standingText({ branch: "plural/x", base: "main", ahead: 0, dirty: false, gone: false, unknown: true })).toBe("Could not compare it with main");
  expect(at({ unknown: true })).toContain(warning);
  expect(at({ unknown: true, gone: true })).toContain(warning);
});
