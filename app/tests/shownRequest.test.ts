import type { InboxRequest } from "@plural/client";
import { describe, expect, it } from "vitest";
import { isStray, keepShown, requestKey } from "../src/session/shownRequest";

const request = (kind: InboxRequest["kind"], id: string) => ({ kind, id }) as InboxRequest;
const shown = (requests: InboxRequest[], before: InboxRequest | null) => requestKey(keepShown(requests, before === null ? null : requestKey(before))[0]!);

describe("the request on the card", () => {
  const [first, second, knock, access, proposal] = [request("approval", "a1"), request("approval", "a2"), request("join", "j1"), request("access", "p1"), request("proposal", "pr1")];

  it("stays while later ones come, and gives way when it is answered", () => {
    expect(shown([knock, access, proposal], proposal)).toBe("proposal:pr1");
    expect(shown([knock, access], proposal)).toBe("join:j1");
    expect(shown([first, second, knock], second)).toBe("approval:a2");
  });

  it("gives way to an approval, which ends by itself", () => {
    expect(shown([first, knock], knock)).toBe("approval:a1");
  });

  it("keeps the others in their order behind it", () => {
    expect(keepShown([knock, access, proposal], "access:p1").map((item) => item.id)).toEqual(["p1", "j1", "pr1"]);
    expect(keepShown([], "join:j1")).toEqual([]);
  });
});

describe("a stray answer", () => {
  it("is the second click of a double click, however slow, and any answer before the card could be read", () => {
    expect(isStray(2, 5_000)).toBe(true);
    expect(isStray(1, 80)).toBe(true);
    expect(isStray(1, 800)).toBe(false);
    // Enter on a focused button clicks with no count.
    expect(isStray(0, 800)).toBe(false);
  });
});
