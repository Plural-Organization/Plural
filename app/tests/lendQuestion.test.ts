// A question from the room's agent is answered by reading only, and at once only where the lender said so.
import { expect, test } from "vitest";
import { answersItself, questionPrompt } from "../src/session/questions";

test("only a question is answered without asking, and only when the lender switched that on", () => {
  expect(answersItself("question", { folder: "/p", answers: true })).toBe(true);
  expect(answersItself("question", { folder: "/p" })).toBe(false);
  expect(answersItself("question", { folder: "/p", answers: false })).toBe(false);
  // A task may change things: it always waits for the person.
  expect(answersItself("task", { folder: "/p", answers: true })).toBe(false);
  // An older room does not say the kind: it is a task.
  expect(answersItself(undefined, { folder: "/p", answers: true })).toBe(false);
  expect(answersItself("question", null)).toBe(false);
});

test("a question's prompt tells the agent it only reads and to leave secrets out", () => {
  const prompt = questionPrompt("Which table holds refresh tokens?", "Dana");
  expect(prompt).toContain("Dana's agent asks you");
  expect(prompt).toContain("reading only");
  expect(prompt).toContain("Do not include secrets");
  expect(prompt.endsWith("Which table holds refresh tokens?")).toBe(true);
});
