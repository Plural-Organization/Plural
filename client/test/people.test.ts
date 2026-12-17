import { describe, expect, it } from "vitest";
import { questionAnswer, questionsFor, tasksFor } from "../src/inbox";
import { emptyState } from "../src/reduce";
import type { QuestionItem, SessionState } from "../src/protocol";

const item: QuestionItem = { question: "Which?", header: "DB", options: [{ label: "Redis", description: "" }, { label: "SQLite", description: "" }], multi_select: true };

function person(id: string, name: string, role: "host" | "participant"): SessionState["participants"][string] {
  return { id, name, role, connected: true } as SessionState["participants"][string];
}

function room(): SessionState {
  const state = emptyState();
  state.participants = { p_host: person("p_host", "Host", "host"), p_a: person("p_a", "Aigerim", "participant"), p_d: person("p_d", "Dauren", "participant") };
  state.questions = { q_1: { id: "q_1", asked_of: "p_a", items: [item], asked_at: "2026-11-28T10:00:00Z", everyone: false } };
  state.delegations = {
    dg_2: { id: "dg_2", to: "p_a", task: "later", kind: "task", status: "waiting", requested_at: "2026-11-28T10:05:00Z" },
    dg_1: { id: "dg_1", to: "p_a", task: "first", kind: "task", status: "working", requested_at: "2026-11-28T10:01:00Z" },
    dg_3: { id: "dg_3", to: "p_d", task: "theirs", kind: "task", status: "waiting", requested_at: "2026-11-28T10:02:00Z" },
  };
  return state;
}

describe("people", () => {
  it("shows a question only to the person whose prompt it is", () => {
    const state = room();
    expect(questionsFor(state, "p_a").map((question) => question.id)).toEqual(["q_1"]);
    expect(questionsFor(state, "p_host")).toEqual([]);
    expect(questionsFor(state, "p_d")).toEqual([]);
  });

  it("a question put to the whole room reaches everyone who works in it, and no viewer", () => {
    const state = room();
    state.participants["p_v"] = { ...person("p_v", "Watcher", "participant"), role: "viewer" } as SessionState["participants"][string];
    state.questions = { q_1: { ...state.questions!["q_1"]!, everyone: true } };
    for (const id of ["p_a", "p_d", "p_host"]) expect(questionsFor(state, id).map((question) => question.id)).toEqual(["q_1"]);
    expect(questionsFor(state, "p_v")).toEqual([]);
  });

  it("hands the question to the host once the person asked has gone", () => {
    const state = room();
    state.participants.p_a = { ...state.participants.p_a!, connected: false };
    expect(questionsFor(state, "p_host").map((question) => question.id)).toEqual(["q_1"]);
    delete state.participants.p_a;
    expect(questionsFor(state, "p_host").map((question) => question.id)).toEqual(["q_1"]);
    expect(questionsFor(state, "p_d")).toEqual([]);
  });

  it("lists a person's tasks oldest first", () => {
    expect(tasksFor(room(), "p_a").map((task) => task.id)).toEqual(["dg_1", "dg_2"]);
  });

  it("joins picked options and keeps what the person typed", () => {
    expect(questionAnswer(item, ["Redis", "SQLite"], "")).toBe("Redis, SQLite");
    expect(questionAnswer(item, [], "Postgres")).toBe("Postgres");
    expect(questionAnswer(item, ["Redis"], "with a TTL")).toBe("Redis; with a TTL");
  });
});

describe("clipped tool output", () => {
  it("keeps the closing signature line of a long report", async () => {
    const { clipOutput } = await import("../src/feed");
    const long = `${"x".repeat(200_000)}\n\n[explore · fast model · 12 tool calls · 3400 tokens]`;
    const clipped = clipOutput(long);
    expect(clipped.endsWith("[explore · fast model · 12 tool calls · 3400 tokens]")).toBe(true);
    expect(clipped.length).toBeLessThan(long.length);
  });
});
