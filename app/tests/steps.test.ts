import type { StepView } from "@plural/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/i18n", () => import("./i18nMock"));

import { isNoise } from "../src/components/chat/work";
import { progressOf, showsSteps } from "../src/lib/steps";

const steps = (...states: StepView["state"][]): StepView[] => states.map((state, index) => ({ text: `step ${index}`, state }));

describe("the agent's steps", () => {
  it("says which one it is at, and the next one between two", () => {
    expect(progressOf(steps("done", "todo", "doing"))).toEqual({ done: 1, total: 3, current: { text: "step 2", state: "doing" } });
    expect(progressOf(steps("done", "todo")).current?.text).toBe("step 1");
  });

  it("goes away with the run that finished it, and stays while something is left", () => {
    expect(showsSteps([], true)).toBe(false);
    expect(showsSteps(steps("done"), true)).toBe(true);
    expect(showsSteps(steps("done"), false)).toBe(false);
    expect(showsSteps(steps("done", "todo"), false)).toBe(true);
  });

  it("is not shown twice: the call that changes it is left out of the chat", () => {
    expect(isNoise({ name: "steps", args: {} })).toBe(true);
  });
});
