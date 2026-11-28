import { describe, expect, it } from "vitest";
import { takeoverCommand } from "./takeover";

describe("takeoverCommand", () => {
  it("quotes the link so the shell takes it whole", () => {
    expect(takeoverCommand("wss://relay.example/r_1?token=a.b")).toBe("plural-host host --takeover 'wss://relay.example/r_1?token=a.b'");
    expect(takeoverCommand("wss://x/r?token=a'; rm -rf ~; '")).toBe("plural-host host --takeover 'wss://x/r?token=a'\\''; rm -rf ~; '\\'''");
  });
});
