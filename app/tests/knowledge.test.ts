// How the context's pages hang together: the tree, the path above a page, where a moved page goes.
import { describe, expect, it, vi } from "vitest";
import type { ContextEntry } from "@plural/client";

// The hub needs a browser; these helpers do not.
vi.mock("../src/state/hub", () => ({ hub: () => ({}) }));
import { between, pageTree, pinnedSize, trail } from "../src/state/knowledge";

const page = (id: string, parent: string | null, position: number, extra: Partial<ContextEntry> = {}): ContextEntry =>
  ({ id, organization_id: "org_1", channel_id: null, parent_id: parent, position, icon: null, title: id, body: "", pinned: false, status: "active", source: null, created_by: "a", created_at: "2026-12-07T00:00:00Z", updated_by: "a", updated_at: "2026-12-07T00:00:00Z", version: 1, ...extra }) as ContextEntry;

describe("context pages", () => {
  const items = [page("b", null, 2), page("a", null, 1), page("a2", "a", 2), page("a1", "a", 1), page("deep", "a1", 1), page("lost", "gone", 1)];

  it("builds the tree in order, with pages whose parent is missing at the top", () => {
    const tree = pageTree(items);
    expect(tree.map((node) => node.entry.id)).toEqual(["a", "lost", "b"]);
    expect(tree[0]!.children.map((node) => node.entry.id)).toEqual(["a1", "a2"]);
    expect(tree[0]!.children[0]!.children.map((node) => node.entry.id)).toEqual(["deep"]);
  });

  it("finds the pages above one", () => {
    expect(trail(items, "deep").map((entry) => entry.id)).toEqual(["a", "a1"]);
    expect(trail(items, "a")).toEqual([]);
  });

  it("puts a page between its neighbours", () => {
    expect(between(1, 2)).toBe(1.5);
    expect(between(null, 1)).toBe(0);
    expect(between(3, null)).toBe(4);
    expect(between(null, null)).toBe(1);
  });

  it("counts the title and body of pinned active pages", () => {
    const pinned = [page("x", null, 1, { pinned: true, title: "abc", body: "12345" }), page("y", null, 2, { pinned: true, status: "proposed", body: "zzz" })];
    expect(pinnedSize(pinned)).toBe(8);
    expect(pinnedSize(pinned, "x")).toBe(0);
  });
});

it("a chat message becomes a page named by its first line, its files along", async () => {
  const { pageFrom } = await import("../src/state/knowledge");
  const message = {
    body: "\n## Deploys go out on **Thursday**\nNot on Fridays.",
    attachments: [
      { id: "att_1", name: "plan.png", kind: "image" },
      { id: "att_2", name: "notes.pdf", kind: "file" },
    ],
  } as unknown as Parameters<typeof pageFrom>[0];
  expect(pageFrom(message)).toEqual({
    title: "Deploys go out on Thursday",
    body: "## Deploys go out on **Thursday**\nNot on Fridays.\n\n![plan.png](plural-attachment:att_1)\n\n[📎 notes.pdf](plural-attachment:att_2)",
  });
});
