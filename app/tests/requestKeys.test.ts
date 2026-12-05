import type { InboxRequest } from "@plural/client";
import { describe, expect, it } from "vitest";
import { requestCommand } from "../src/session/useRequestKeys";

const join = { kind: "join", id: "j1" } as InboxRequest;
const call = { kind: "approval", id: "a1", approval: { id: "a1", folder: null } } as InboxRequest;
const folder = { kind: "approval", id: "a2", approval: { id: "a2", folder: { folder: "/tmp/x" } } } as unknown as InboxRequest;

describe("requestCommand", () => {
  it("answers a knock three ways and ignores other keys", () => {
    expect(requestCommand(join, "v", false)).toEqual({ type: "join.decide", request_id: "j1", decision: "viewer" });
    expect(requestCommand(join, "x", false)).toBeNull();
  });

  it("keeps lasting rules with the host and folder keys apart", () => {
    expect(requestCommand(call, "a", false)).toMatchObject({ decision: "always" });
    expect(requestCommand(call, "a", true)).toBeNull();
    expect(requestCommand(folder, "y", false)).toBeNull();
    expect(requestCommand(folder, "w", false)).toMatchObject({ decision: "write" });
  });
});
