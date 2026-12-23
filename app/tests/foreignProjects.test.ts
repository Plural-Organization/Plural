import { expect, test } from "vitest";
import { foreignProjects, whereabouts } from "../src/lib/foreign-agents";

const session = (source: string, path: string | undefined, updated_at: string) => ({ source, updated_at, project: { id: "f", name: "n", ...(path === undefined ? {} : { path }) } });

test("sessions are grouped by their folder, the folder worked in last first", () => {
  const found = foreignProjects([
    session("codex", "/code/shop", "2026-12-01T10:00:00Z"),
    session("claude-code", "/code/blog", "2026-12-03T10:00:00Z"),
    session("claude-code", "/code/shop", "2026-12-05T10:00:00Z"),
    session("claude-code", "/code/shop", "2026-11-01T10:00:00Z"),
  ]);
  expect(found).toEqual([
    { folder: "/code/shop", sessions: 3, sources: ["claude-code", "codex"], updatedAt: "2026-12-05T10:00:00Z" },
    { folder: "/code/blog", sessions: 1, sources: ["claude-code"], updatedAt: "2026-12-03T10:00:00Z" },
  ]);
});

test("a session whose folder is not told belongs to no project", () => {
  expect(foreignProjects([session("codex", undefined, "2026-12-01T10:00:00Z")])).toEqual([]);
});

test("a folder says where it lies, by the end of its path", () => {
  expect(whereabouts("/Users/dana/work/client/final")).toBe("…/work/client");
  expect(whereabouts("/code/final")).toBe("code");
  expect(whereabouts("C:\\Users\\dana\\final")).toBe("…/Users/dana");
});
