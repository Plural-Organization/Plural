import { renderToStaticMarkup } from "react-dom/server";
import { emptyState, type QuestionView } from "@plural/client";
import { expect, test } from "vitest";
import { questionItems } from "./items";
import { QuestionCard } from "./QuestionCard";

const question: QuestionView = {
  id: "q_1",
  asked_of: "p_a",
  asked_at: "2026-11-28T10:00:00Z",
  items: [
    {
      question: "Which database should the cache use?",
      header: "Database",
      multi_select: false,
      options: [
        { label: "Redis (Recommended)", description: "Already in the stack" },
        { label: "SQLite", description: "" },
      ],
    },
  ],
};

function room() {
  const state = emptyState();
  state.participants = {
    p_a: { id: "p_a", name: "Aigerim", role: "participant", connected: true } as never,
    p_host: { id: "p_host", name: "Host", role: "host", connected: true } as never,
  };
  state.questions = { q_1: question };
  return state;
}

test("the agent's question shows its options, a way to write your own, and skip", () => {
  const html = renderToStaticMarkup(<QuestionCard question={question} state={room()} meId="p_a" send={() => undefined} />);
  for (const text of ["The agent asks", "you", "Database", "Which database", "Redis (Recommended)", "Already in the stack", "Or write your own answer", "skip"]) {
    expect(html).toContain(text);
  }
});

test("the host sees whom the agent asked", () => {
  const html = renderToStaticMarkup(<QuestionCard question={question} state={room()} meId="p_host" send={() => undefined} />);
  expect(html).toContain("Aigerim");
});

test("a question reaches the person asked and the host, nobody else", () => {
  expect(questionItems(room(), "p_a").map((item) => item.id)).toEqual(["q_1"]);
  expect(questionItems(room(), "p_host").map((item) => item.id)).toEqual(["q_1"]);
  expect(questionItems(room(), "p_x")).toEqual([]);
});
