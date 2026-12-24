// A line becomes a task others can take without asking (ADR 0057): the person's own agent reads the code, asks
// what only a person can decide, and writes the text. Here are the words it gets and the reading of what it answers.

export interface PrepareQuestion {
  question: string;
  /** What in the code makes it a question. */
  why: string;
  options: string[];
}

export interface PreparedTask {
  title: string;
  text: string;
  repo: string | null;
}

export type Prepared = { questions: PrepareQuestion[] } | { task: PreparedTask; /** The same work as tasks one after another; empty when one is enough. */ split: PreparedTask[] };

export interface Asked {
  title: string;
  text: string;
  /** The repository of the folder the agent reads. */
  repo: string;
  /** All of the channel's: a part may belong to another one. */
  repos: readonly string[];
  goal: string | null;
}

const MAX_QUESTIONS = 3;
const MAX_OPTIONS = 4;
const MAX_SPLIT = 4;
const MAX_TEXT = 8000;

const FORMAT = `Answer with one JSON object in a \`\`\`json block and nothing after it. Either questions:
{"questions": [{"question": "...", "why": "what in the code makes it a question", "options": ["...", "..."]}]}
or the task:
{"task": {"title": "...", "text": "..."}, "split": []}`;

const WRITING = `The text says what to do, then "done when" as a list that can be checked, then where to look, with real paths of files you have opened. Say nothing you have not seen in the code. It must be clear to a colleague who was not here, and to their agent. Plain words, no more than 2000 characters. Write in the language the person wrote in.
If it is clearly more than one pull request, also give "split": two to ${MAX_SPLIT} tasks, each {"title", "text", "repo"} with a whole text of its own, in the order they have to be done. "task" is still the whole work, in case the person keeps it as one.`;

export function preparePrompt({ title, text, repo, repos, goal }: Asked): string {
  return `Prepare a task for the team. Only read: this session cannot change anything.

What is wanted: ${title}${text === "" ? "" : `\n${text}`}
${goal === null ? "" : `\nThe goal of the channel it goes to: ${goal}`}
This folder is ${repo}.${repos.length > 1 ? ` The channel's repositories are ${repos.join(", ")}; you see only this one, so say so where another matters.` : ""}

Look at the code it is about. If there is something only a person can decide and it would change the work, ask: at most ${MAX_QUESTIONS} questions, each with two to ${MAX_OPTIONS} short options, the one you advise first. Do not ask what the code answers, or what does not matter much. With nothing to ask, write the task.

${WRITING}

${FORMAT}`;
}

/** The answers, in the order of the questions; one that was not given is the agent's to decide. */
export function answersPrompt(questions: readonly PrepareQuestion[], answers: readonly (string | null)[], more: string): string {
  const said = questions.map((item, at) => `- ${item.question} ${answers[at] ?? "(you decide, and say in the text what you chose)"}`);
  return `The answers:
${said.join("\n")}${more === "" ? "" : `\n\nThe person adds: ${more}`}

Now write the task. Ask nothing more.

${WRITING}

${FORMAT}`;
}

const words = (value: unknown, limit: number): string => (typeof value === "string" ? value.trim().slice(0, limit) : "");
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : []);

function taskIn(value: unknown, asked: Pick<Asked, "repo" | "repos">): PreparedTask | null {
  if (value === null || typeof value !== "object") return null;
  const found = value as Record<string, unknown>;
  const title = words(found.title, 200).replace(/\s+/g, " ");
  const text = words(found.text, MAX_TEXT);
  // A repository the channel does not have would be refused by the hub.
  const repo = typeof found.repo === "string" && asked.repos.includes(found.repo) ? found.repo : asked.repo;
  return title === "" || text === "" ? null : { title, text, repo };
}

/** The parts as one task again. An agent that split the work keeps the details in the parts. It may be longer than a task: the form says so. */
export function joined(task: PreparedTask, parts: readonly PreparedTask[]): PreparedTask {
  const all = parts.map((part, at) => `${at + 1}. ${part.title}${part.repo === task.repo || part.repo === null ? "" : ` (${part.repo})`}\n${part.text}`);
  return { ...task, text: [task.text, ...all].join("\n\n") };
}

/** What the agent answered; null when it is not what was asked for. */
export function readPrepared(answer: string, asked: Pick<Asked, "repo" | "repos">): Prepared | null {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start === -1 || end < start) return null;
  let found: Record<string, unknown>;
  try {
    found = JSON.parse(answer.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const task = taskIn(found.task, asked);
  if (task !== null) {
    const parts = list(found.split).map((item) => taskIn(item, asked));
    const whole = parts.length >= 2 && parts.length <= MAX_SPLIT && parts.every((item) => item !== null);
    return { task, split: whole ? parts : [] };
  }
  const questions = list(found.questions)
    .map((item) => ({ question: words(item.question, 300), why: words(item.why, 400), options: (Array.isArray(item.options) ? item.options : []).map((option) => words(option, 120)).filter((option) => option !== "").slice(0, MAX_OPTIONS) }))
    .filter((item) => item.question !== "" && item.options.length > 0)
    .slice(0, MAX_QUESTIONS);
  return questions.length > 0 ? { questions } : null;
}
