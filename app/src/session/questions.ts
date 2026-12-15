// A question the room's agent asks a lent agent: answered by reading only, and without asking the
// lender each time only where they said so.
import type { Lending } from "./lend";

/** What the agent reads when it is asked a question: answer from what is here, and change nothing. */
export function questionPrompt(question: string, from: string): string {
  return `${from}'s agent asks you this from a shared session. Find the answer here, in this folder, by reading only: you cannot edit files or run commands in this run. Answer in a few lines, with the file and line where it helps, and say so plainly if the answer is not here. Do not include secrets, keys or tokens. Your answer is all they will see.\n\n${question}`;
}

/** Whether a task that just arrived is answered without asking: only a question, and only where this person said so. */
export function answersItself(kind: string | undefined, lending: Lending | null): boolean {
  return kind === "question" && lending?.answers === true;
}
