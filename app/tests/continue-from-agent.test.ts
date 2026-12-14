import type { ForeignSession } from "@plural/client";
import { describe, expect, it, vi } from "vitest";
import { groupByFolder } from "~/lib/foreign-folders";

vi.mock("~/platform", () => ({}));

const session = (id: string, path: string | undefined, at: string, room: string | null = null): ForeignSession => ({
  id,
  source: "codex",
  title: id,
  folder: path?.split("/").at(-1) ?? "",
  project: { id: `f_${id}`, name: "", ...(path === undefined ? {} : { path }) },
  updated_at: at,
  room,
});

describe("another agent's sessions by folder", () => {
  it("puts the chosen folder first, the rest by their newest, and each folder's newest first", () => {
    const groups = groupByFolder(
      [
        session("codex:a1", "/w/api", "2026-12-01T00:00:00Z"),
        session("codex:b1", "/w/app", "2026-12-03T00:00:00Z"),
        session("codex:a2", "/w/api", "2026-12-02T00:00:00Z"),
        session("codex:c1", "/x/app", "2026-12-04T00:00:00Z"),
      ],
      "/w/api",
    );
    expect(groups.map((group) => [group.folder, group.items.map((item) => item.id)])).toEqual([
      ["/w/api", ["codex:a2", "codex:a1"]],
      ["/x/app", ["codex:c1"]],
      ["/w/app", ["codex:b1"]],
    ]);
  });

  it("lists one session once, and leaves out those continued already or with no folder here", () => {
    const groups = groupByFolder(
      [session("codex:a1", "/w/api", "2026-12-01T00:00:00Z"), session("codex:a1", "/w/api", "2026-12-01T00:00:00Z"), session("codex:d1", "/w/api", "2026-12-05T00:00:00Z", "r_1"), session("codex:e1", undefined, "2026-12-05T00:00:00Z")],
      null,
    );
    expect(groups).toEqual([{ folder: "/w/api", items: [expect.objectContaining({ id: "codex:a1" })] }]);
  });
});
