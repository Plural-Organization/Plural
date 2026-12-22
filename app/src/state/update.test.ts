import { describe, expect, it, vi } from "vitest";

vi.mock("~/platform", () => ({ shell: () => ({ kind: "browser" }) }));

const { currentUpdate, noteUpdate, offered, putOff } = await import("./update");
const at = (latest: string | null, stage: "none" | "downloading" | "ready" = "none", supported = true) => ({ supported, current: "0.4.10", latest, stage, problem: null });

describe("the update", () => {
  it("is known only where the app can install it", () => {
    noteUpdate(at("0.4.11"));
    expect(currentUpdate()?.latest).toBe("0.4.11");
    noteUpdate(at("0.4.11", "none", false));
    expect(currentUpdate()).toBeNull();
  });

  it("is offered once it is downloaded, and not again after Later until a newer one", () => {
    noteUpdate(at("0.4.11", "downloading"));
    expect(offered()).toBeNull();
    noteUpdate(at("0.4.11", "ready"));
    expect(offered()).toBe("0.4.11");
    putOff();
    expect(offered()).toBeNull();
    // Another check finds the same one: still put off, and still there for Settings.
    noteUpdate(at("0.4.11", "ready"));
    expect(offered()).toBeNull();
    expect(currentUpdate()?.stage).toBe("ready");
    noteUpdate(at("0.4.12", "ready"));
    expect(offered()).toBe("0.4.12");
  });
});
