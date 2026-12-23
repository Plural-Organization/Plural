// Lending this person's agent to a room someone else hosts. A task the room's agent hands over
// runs in a session of this person's own, on this computer, in the folder they lent; its steps
// go back to the room as live lines and its last answer as the report.
import { SessionClient, type JoinLink } from "@plural/client";
import { useSyncExternalStore } from "react";
import { clientInfo } from "~/platform";
import { hostDevice } from "~/shell/computers";
import { onOtherTab } from "~/lib/otherTabs";

const KEY = "plural.desktop.lending";

export interface Lending {
  /** The folder tasks from that room run in. */
  folder: string;
  /** Questions from that room's agent are answered without asking this person each time. A question only reads. */
  answers?: boolean;
}

function load(): Record<string, Lending> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" ? (value as Record<string, Lending>) : {};
  } catch {
    return {};
  }
}

let current = load();
const listeners = new Set<() => void>();
onOtherTab([KEY], () => {
  current = load();
  listeners.forEach((listener) => listener());
});

export function setLending(room: string, lending: Lending | null): void {
  const next = { ...current };
  if (lending === null) delete next[room];
  else next[room] = lending;
  current = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Lent until the window closes.
  }
  listeners.forEach((listener) => listener());
}

export function useLending(room: string): Lending | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current[room] ?? null,
  );
}

/** What the agent writes for the room: the task, and that the report is all the room sees. */
export function taskPrompt(task: string, from: string): string {
  return `${from}'s agent handed you this task from a shared session. Do it here, in this folder, then end with a short report: what you did, what you found, and anything they must check. The report is all they will see.\n\n${task}`;
}

/**
 * Runs one task in this person's own session (`link` is its host link) and returns the last thing
 * the agent wrote. `onLine` gets each step as it starts. Stopping `signal` stops the run. `onAlone` is called at
 * the end when nobody else is in the session and nothing else was asked there.
 */
export async function runTask(link: JoinLink, name: string, prompt: string, onLine: (line: string) => void, signal: AbortSignal, readOnly = false, onAlone?: () => void): Promise<string> {
  const client = new SessionClient(link, { name, client: clientInfo(), device: hostDevice });
  let asked = false;
  let promptId: string | null = null;
  let runId: string | null = null;
  let last = "";
  let shared = false;
  const stop = () => {
    if (runId !== null) void client.send({ type: "run.abort" }).catch(() => undefined);
    client.close();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    // Stopped while its session was still starting: nothing is asked there.
    if (signal.aborted) throw new Error("stopped on their computer");
    for await (const event of client.events()) {
      if (event.type === "prompt.accepted" && (promptId === null ? event.author_id !== client.projection.meId : event.prompt_id !== promptId)) shared = true;
      if (!asked && client.status === "online" && client.projection.meId !== null) {
        asked = true;
        // A question's run may only read: the engine refuses it any tool that changes or sends.
        await client.send({ type: "prompt.submit", text: prompt, delivery: "now", ...(readOnly ? { read_only: true } : {}) });
      }
      if (event.type === "prompt.accepted" && event.author_id === client.projection.meId && promptId === null) {
        promptId = event.prompt_id;
        // An engine from before 0.4.13 drops `read_only` without a word and would run the question with every tool.
        if (readOnly && event.provenance.read_only !== true) {
          await client.send({ type: "run.abort" }).catch(() => undefined);
          throw new Error("the Plural that runs there is too old to answer by reading only; it has to be restarted after its update");
        }
      }
      else if (event.type === "run.started" && event.prompt_id === promptId) runId = event.run_id;
      else if (event.type === "tool.started" && event.run_id === runId) onLine(`${event.call.name} ${event.call.subject}`.trim());
      else if (event.type === "approval.requested") onLine(`waits for your approval: ${event.approval.call.name} ${event.approval.call.subject}`.trim());
      else if (event.type === "message.ended" && event.run_id === runId && event.text.trim()) last = event.text.trim();
      else if (event.type === "run.ended" && event.run_id === runId) {
        if (event.reason === "aborted") throw new Error("stopped on their computer");
        if (!last) throw new Error(event.error ?? "the agent wrote nothing");
        return last;
      }
    }
    throw new Error(signal.aborted ? "stopped on their computer" : "their session closed before the task finished");
  } finally {
    signal.removeEventListener("abort", stop);
    client.close();
    const { state, meId } = client.projection;
    if (!shared && !Object.values(state.participants).some((person) => person.connected && person.id !== meId)) onAlone?.();
  }
}
