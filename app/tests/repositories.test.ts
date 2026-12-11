// Which repository the Changes tab opens on, and what its repository and branch menus list.
import { expect, test, vi } from "vitest";
import type { Branch, Repository, RepositoryState } from "../src/platform.ts";
import { pickRepository } from "../src/components/details/ChangesTab.tsx";
import { grouped, offered } from "../src/components/details/RepositoryMenus.tsx";

vi.mock("~/platform", () => ({ shell: vi.fn(), reason: String, agoPhrase: String }));
vi.mock("~/i18n", () => ({ t: (text: string) => text }));

const repo = (path: string, state: RepositoryState = "clean"): Repository => ({ path, name: path || "market", branch: "main", changed: state === "clean" ? 0 : 1, state });
const branch = (name: string, remote = false): Branch => ({ ref: `refs/${remote ? "remotes" : "heads"}/${name}`, name, remote, at: "2026-12-11T00:00:00Z" });

test("the tab stays at its repository, and else opens on the first with changes", () => {
  const all = [repo("acl"), repo("auth-api", "added"), repo("cart", "modified")];
  expect(pickRepository(all, "acl")?.path).toBe("acl");
  expect(pickRepository(all, null)?.path).toBe("auth-api");
  expect(pickRepository(all, "removed")?.path).toBe("auth-api");
  expect(pickRepository([repo(""), repo("inner")], null)?.path).toBe("");
  expect(pickRepository([], "acl")).toBeNull();
});

test("repositories with changes come first, also in a search", () => {
  const all = [repo("acl"), repo("auth-api", "added"), repo("auth-web"), repo("cart", "unreadable")];
  expect(grouped(all, "").changed.map((item) => item.path)).toEqual(["auth-api", "cart"]);
  expect(grouped(all, " AUTH ")).toEqual({ changed: [all[1]], clean: [all[2]] });
});

test("a new branch is offered only under a name no branch has", () => {
  const all = [branch("main"), branch("origin/feature/one", true)];
  expect(offered(all, "").fresh).toBeNull();
  expect(offered(all, "main").fresh).toBeNull();
  expect(offered(all, "fix the cart")).toEqual({ found: [], fresh: "fix-the-cart" });
  expect(offered(all, "feature/one")).toEqual({ found: [all[1]], fresh: null });
});
