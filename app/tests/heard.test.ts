// Sentences that reach the app as ready English are said again in the app's language.
import { readdirSync, readFileSync } from "node:fs";
import { absorb, emptyFeed, listedCommands, Projection, type Event, type FeedItem } from "@plural/client";
import { afterEach, expect, test, vi } from "vitest";
import { setLang } from "../src/i18n/index.ts";
import { heard } from "../src/i18n/heard.ts";
import { FROM_CLIENT, FROM_ENGINE, FROM_HUB } from "../src/i18n/heardTexts.ts";
import { kk } from "../src/i18n/kk.ts";
import { ru } from "../src/i18n/ru.ts";
import { zh } from "../src/i18n/zh.ts";
import { roomActivity } from "../src/components/chat/work.ts";

vi.hoisted(() => Object.assign(globalThis, { document: { documentElement: {} } }));

const ALL = [...FROM_CLIENT, ...FROM_ENGINE, ...FROM_HUB];
const valuesOf = (text: string) => new Set([...text.matchAll(/\{(\w+)(?::[^{}]*)?\}/g)].map((found) => found[1]!));

afterEach(() => setLang("en"));

test.each(Object.entries({ ru, kk, zh }))("%s has every sentence, and asks for no value the English does not give", (_, dictionary) => {
  expect(ALL.filter((text) => !(text in dictionary))).toEqual([]);
  expect(ALL.filter((text) => [...valuesOf(dictionary[text]!)].some((name) => !valuesOf(text).has(name)))).toEqual([]);
});

test("every sentence is still the engine's own: one reworded there is reworded in the list", () => {
  const root = new URL("../../src/plural/", import.meta.url);
  const source = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".py") && !path.startsWith("fake_hub"))
    .map((path) => readFileSync(new URL(path, root), "utf8").replace(/"\s*\n\s*f?"/g, "").replace(/\\"/g, '"'))
    .join("\n");
  // Put together there from a role, or from what the model lacks and how many files it was not given.
  const parts = (text: string) => text.replace(/^(?:viewer|participant) (?=cannot )/, "").replace(/(?<=pictures.*)(?=: it was told)/, "{and}").replace(/^Asked in every mode: (.*?)( and cannot be undone)?\.$/, "$1").split(/\{\w+\}/).map((part) => part.trim()).filter((part) => /[a-z]{2}/i.test(part));
  expect(FROM_ENGINE.filter((text) => !parts(text).every((part) => source.includes(part)))).toEqual([]);
});

test("names, commands and what people wrote stay as they are, and a reason inside is translated too", () => {
  setLang("ru");
  expect(heard("the agent may use web_fetch without asking")).toBe("Агент может использовать web_fetch без вопросов");
  expect(heard("the agent may use sub-agents without asking")).toBe("Агент может использовать сабагентов без вопросов");
  expect(heard("Files answered: Search · no such room")).toBe("Ответ от Files: Search · no such room");
  expect(heard("run failed: the model gave no answer")).toBe("Ошибка агента: модель не дала ответа");
  expect(heard("an account can link 3 computers")).toBe("к аккаунту можно привязать 3 компьютера");
});

test("a counted notice keeps its count, and several at once are translated line by line", () => {
  setLang("ru");
  expect(heard("The agent was stopped ×3")).toBe("Агент остановлен ×3");
  expect(heard("plugin a failed: boom\nplugin b failed: unknown error")).toBe("Плагин a не сработал: boom\nПлагин b не сработал: неизвестная ошибка");
});

test("what the app does not know, and everything in English, comes as it was", () => {
  expect(heard("run failed: x")).toBe("run failed: x");
  setLang("ru");
  expect(heard("ENOENT: no such file")).toBe("ENOENT: no such file");
});

test("the lines of a session have a translation, whatever happened in it", () => {
  setLang("ru");
  const id = "p_x";
  const request = { participant_id: id, note: "please", focus: "tests" };
  const call = { id: "c", name: "bash", subject: "ls", args: {} };
  const events: Record<string, unknown>[] = [
    { type: "session.welcome", agent: "demo" },
    { type: "board.opened", by: id, open: true },
    { type: "board.opened", by: id, open: false },
    ...["host", "participant", "viewer"].map((role) => ({ type: "participant.role_changed", participant_id: id, role })),
    { type: "participant.revoked", participant_id: id },
    { type: "briefing.requested", request },
    { type: "briefing.requested", request: { participant_id: id } },
    ...["granted", "refused"].flatMap((decision) => [{ type: "briefing.resolved", participant_id: id, decision }, { type: "access.resolved", participant_id: id, decision }]),
    { type: "briefing.delivered", to: id, error: null },
    { type: "briefing.delivered", to: id, error: "x" },
    { type: "plugin.context", plugin: "p", text: "abc" },
    ...["off", "ask", "team"].map((mode) => ({ type: "briefing.sharing_changed", mode })),
    { type: "briefing.imported", item: { source: "Ann", as_of_seq: null } },
    { type: "briefing.imported", item: { source: "Ann", as_of_seq: 4 } },
    { type: "access.requested", request },
    { type: "access.requested", request: { participant_id: id } },
    ...["mention", "all"].map((mode) => ({ type: "session.chat_mode_changed", mode })),
    ...["open", "review"].map((mode) => ({ type: "session.prompt_mode_changed", mode })),
    { type: "host.handover_offered", name: "Ann" },
    { type: "host.handover_accepted", participant_id: id },
    ...["declined", "expired", "cancelled"].map((reason) => ({ type: "host.handover_ended", reason })),
    { type: "host.handed_over", name: "Ann", former_host_name: "Bob" },
    ...[true, false].flatMap((enabled) => [{ type: "trusted.changed", participant_id: id, enabled }, { type: "approver.changed", participant_id: id, enabled }]),
    { type: "skills.changed", added: ["a"], removed: ["b"] },
    { type: "skills.changed", added: ["a"], removed: [] },
    { type: "skills.changed", added: [], removed: ["b"] },
    { type: "tools.loaded", tools: ["a", "b"] },
    { type: "plugins.changed", plugins: [{ name: "p", status: "failed", error: null }] },
    { type: "command.invoked", invoker_id: id, command: "fix", args: "now" },
    { type: "prompt.dequeued", prompt_id: "q", reason: "dropped" },
    { type: "proposal.created", proposal: { author_id: id, text: "x" } },
    { type: "proposal.approved", decided_by: id },
    { type: "proposal.rejected", decided_by: id },
    { type: "run.ended", reason: "aborted" },
    ...["error", "limit"].flatMap((reason) => [{ type: "run.ended", reason, error: "x" }, { type: "run.ended", reason, error: null }]),
    { type: "question.answered", answered_by: id, skipped: true },
    { type: "question.answered", answered_by: null, skipped: true },
    { type: "question.answered", answered_by: id, answers: ["yes"] },
    ...["own", "host"].map((mode) => ({ type: "session.guest_agent_changed", mode })),
    { type: "peer.resolved", granted: false, decided_by: null, participant_id: id },
    { type: "peer.resolved", granted: false, decided_by: id, participant_id: id },
    { type: "peer.answered", to: id, error: null },
    { type: "peer.answered", to: id, error: "x" },
    { type: "helper.changed", participant_id: id, helper: { agent: "Codex" } },
    { type: "helper.changed", participant_id: id, helper: null },
    { type: "delegation.accepted", delegation_id: "d" },
    ...["done", "declined", "failed"].map((outcome) => ({ type: "delegation.finished", to: id, outcome })),
    ...["reject", "block", "always", "once"].flatMap((decision) => [null, id].map((resolved_by) => ({ type: "approval.resolved", approval_id: "a", decision, resolved_by }))),
    ...["reject", "once"].flatMap((decision) => [null, id].map((resolved_by) => ({ type: "approval.resolved", approval_id: "mate", decision, resolved_by }))),
    ...["allow", "deny", "ask"].flatMap((action) => ["bash", "teammate", "ask_session", "ask_user", "agent"].map((tool) => ({ type: "policy.rule_added", rule: { action, tool, pattern: "*" } }))),
    { type: "attachment.added", attachment: { owner_id: id, name: "a.png" } },
    { type: "import.link", url: null },
    { type: "import.link", url: "https://x.y" },
    { type: "relay.status", connected: true },
    { type: "relay.status", connected: false, reason: null },
  ];
  const left: string[] = [];
  for (const event of events) {
    const start = { ...emptyFeed(), approvals: { a: call, mate: { ...call, name: "teammate", args: { person: "Ann" } } } } as never;
    const projection = new Projection();
    projection.meId = "p_me";
    const items: FeedItem[] = absorb(start, event as unknown as Event, projection).items;
    expect(items, JSON.stringify(event)).toHaveLength(1);
    for (const item of items) if (item.kind === "notice" && !/[а-я]/i.test(heard(item.text))) left.push(item.text);
  }
  expect(left).toEqual([]);
});

test("every command says what it does", () => {
  setLang("ru");
  expect(listedCommands("web").filter((command) => heard(command.description) === command.description).map((command) => command.name)).toEqual([]);
});

test("what a shared session is at reads in the app's language, the agent's own words as they are", () => {
  setLang("ru");
  expect(roomActivity("Waits for approval: bash npm test")).toBe("Ждёт разрешения: bash npm test");
  expect(roomActivity("Running bash npm test")).toBe("Работает npm test");
  expect(roomActivity("Running the tests now.")).toBe("Running the tests now.");
  expect(roomActivity(null)).toBeNull();
});
