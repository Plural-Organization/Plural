// The agent's list of steps (ADR 0049), in a line: which one it is at, and how far that is.
import type { StepView } from "@plural/client";

export interface Progress {
  done: number;
  total: number;
  /** The step it is at, or the next one; none once every step is done. */
  current: StepView | null;
}

export function progressOf(steps: readonly StepView[]): Progress {
  const current = steps.find((step) => step.state === "doing") ?? steps.find((step) => step.state !== "done") ?? null;
  return { done: steps.filter((step) => step.state === "done").length, total: steps.length, current };
}

/** Whether the list belongs above the message box: while there is something left, or the run that finished it goes on. */
export function showsSteps(steps: readonly StepView[], running: boolean): boolean {
  return steps.length > 0 && (running || progressOf(steps).current !== null);
}
