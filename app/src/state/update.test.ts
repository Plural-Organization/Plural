import { describe, expect, it, vi } from "vitest";

vi.mock("~/platform", () => ({ shell: () => ({ kind: "browser" }) }));

const { currentUpdate, noteUpdate } = await import("./update");

describe("noteUpdate", () => {
  it("keeps a newer version only where the app can install it", () => {
    noteUpdate({ supported: true, latest: "0.4.11" });
    expect(currentUpdate()).toBe("0.4.11");
    noteUpdate({ supported: true, latest: null });
    expect(currentUpdate()).toBeNull();
    noteUpdate({ supported: false, latest: "0.4.11" });
    expect(currentUpdate()).toBeNull();
  });
});
