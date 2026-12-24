// "Prepare with your agent" (ADR 0057): what the agent is asked, and what is taken from its answer.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Questions, Split } from "../src/components/hub/tasks/PrepareTask";
import { answersPrompt, joined, preparePrompt, readPrepared } from "../src/lib/prepareTask";

vi.mock("~/i18n", () => ({ lang: () => "en", t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])) }));
vi.mock("~/platform", () => ({ reason: String, folderName: String, clientInfo: () => ({}) }));
vi.mock("~/state/inboxRun", () => ({ runIn: () => Promise.resolve("") }));

const WEB = "github.com/acme/web";
const API = "github.com/acme/api";
const asked = { title: "Save the card", text: "", repo: WEB, repos: [WEB, API], goal: "Pay by card" };
const read = (value: unknown, around = (json: string) => json) => readPrepared(around(JSON.stringify(value)), asked);

test("the agent is told what is wanted, where it is, and to answer in one form", () => {
  const prompt = preparePrompt(asked);
  for (const part of ["Save the card", "Pay by card", `This folder is ${WEB}`, API, "Only read", '"questions"']) expect(prompt).toContain(part);
});

test("a task is read out of the words around it, and a repository the channel lacks is not taken", () => {
  const task = { title: "Save  the\ncard", text: "Do {it}.", repo: "github.com/evil/x" };
  expect(read({ task, split: [] }, (json) => `Here:\n\`\`\`json\n${json}\n\`\`\``)).toEqual({ task: { title: "Save the card", text: "Do {it}.", repo: WEB }, split: [] });
  const part = { title: "A", text: "x", repo: API };
  expect(read({ task, split: [part, { ...part, repo: WEB }] })).toMatchObject({ split: [{ repo: API }, { repo: WEB }] });
  // A part without its text, or one part alone, is no way to split it.
  expect(read({ task, split: [part, { title: "B" }] })).toMatchObject({ split: [] });
  expect(read({ task, split: [part] })).toMatchObject({ split: [] });
});

test("questions need something to choose from, and there are no more than three", () => {
  const one = { question: "When?", why: "", options: ["Always", "", 3, "If ticked"] };
  expect(read({ questions: [one, { question: "No options", options: [] }, one, one, one] })).toEqual({ questions: Array(3).fill({ question: "When?", why: "", options: ["Always", "If ticked"] }) });
});

test("parts kept as one task lose none of their words", () => {
  const whole = joined({ title: "Save the card", text: "Both.", repo: WEB }, [{ title: "Hub", text: "Add a route.", repo: API }, { title: "Form", text: "Add a box.", repo: WEB }]);
  expect(whole).toEqual({ title: "Save the card", text: `Both.\n\n1. Hub (${API})\nAdd a route.\n\n2. Form\nAdd a box.`, repo: WEB });
});

test("an answer that is something else is not made into a task", () => {
  for (const answer of ["I could not find it.", "{not json}", "{}", '{"task": {"title": "Only a title"}}', '{"questions": "none"}']) expect(readPrepared(answer, asked)).toBeNull();
});

test("what the person did not answer is the agent's to decide", () => {
  const questions = [{ question: "When?", why: "", options: ["Always"] }, { question: "Where?", why: "", options: ["Here"] }];
  const prompt = answersPrompt(questions, ["Always", null], "Only signed in");
  expect(prompt).toContain("- When? Always\n- Where? (you decide");
  expect(prompt).toContain("The person adds: Only signed in");
});

test("the advised option is chosen, and a split shows each text whole", () => {
  const html = renderToStaticMarkup(<Questions questions={[{ question: "When?", why: "No box yet", options: ["If ticked", "Always"] }]} onAnswer={() => undefined} onBack={() => undefined} />);
  expect(html).toMatch(/aria-pressed="true"[^>]*>If ticked/);
  expect(html).toMatch(/aria-pressed="false"[^>]*>Always/);
  const split = renderToStaticMarkup(<Split tasks={[{ title: "One", text: "a\u200bb", repo: API }, { title: "Two", text: "Second", repo: WEB }]} busy={false} problem={null} onOne={() => undefined} onCreate={() => undefined} />);
  expect(split).toContain("Create 2 tasks");
  // Nothing in it hides from the person who sends it.
  expect(split).toContain("U+200B");
});
