import type { FeedItem } from "@plural/client";
import { describe, expect, it } from "vitest";
import { filesAfter, promptsBeforeChanges, restoredFiles } from "../src/lib/restore";

const prompt = (id: string) => ({ kind: "user", id }) as FeedItem;
const write = (subject: string, status = "ok") => ({ kind: "tool", id: subject, status, call: { name: "edit", subject } }) as FeedItem;

describe("putting files back", () => {
  const items = [prompt("p1"), write("a.py"), prompt("p2"), write("b.py"), write("a.py"), write("b.py"), write("no.py", "failed"), prompt("p3")];

  it("names the files changed after a message, once each", () => {
    expect(filesAfter(items, "p1")).toEqual(["a.py", "b.py"]);
    expect(filesAfter(items, "p2")).toEqual(["b.py", "a.py"]);
    expect(filesAfter(items, "p3")).toEqual([]);
  });

  it("is offered only where something changed since", () => {
    expect(promptsBeforeChanges(items)).toEqual(["p1", "p2"]);
    expect(promptsBeforeChanges([prompt("p1")])).toEqual([]);
  });

  it("reads the room's note", () => {
    expect(restoredFiles("restored a b.py\nleft c.py")).toEqual({ restored: ["a b.py"], left: ["c.py"] });
  });
});
