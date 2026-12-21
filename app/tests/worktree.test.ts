// A session in a worktree is listed under the repository it was cut from, not under its own folder (ADR 0044).
import { expect, test, vi } from "vitest";
import { standingText } from "../src/components/details/WorktreeBar";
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

test("what there is to merge is said in words", () => {
  const at = (ahead: number, dirty: boolean, gone = false) => standingText({ branch: "plural/x", base: "main", ahead, dirty, gone });
  expect(at(0, false)).toBe("Nothing to merge yet");
  expect(at(0, true)).toBe("Changes not committed yet");
  expect(at(1, false)).toBe("1 commit ahead of main");
  expect(at(3, true)).toBe("3 commits and changes not committed yet");
  expect(at(2, true, true)).toBe("Its folder is gone");
});
