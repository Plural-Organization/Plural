import type { CommandOf } from "../protocol";
import type { TeamTask } from "../protocol/hub";

export type TaskStart = CommandOf<"task.start">;

/**
 * The first prompt of a session made for a task: the text as it was taken, as the person's own prompt (ADR 0057).
 * `authorName` is whoever last wrote that text; `mode` is what the person chose for the project on this computer.
 */
export function taskStart(task: TeamTask, authorName: string, mode: TaskStart["mode"], clientRequestId?: string): TaskStart {
  return {
    type: "task.start",
    task: { id: task.id, number: task.number, title: task.title, text_version: task.text_version, author_name: authorName, written_by: task.written_by ?? "person" },
    text: task.text ?? "",
    mode,
    ...(clientRequestId === undefined ? {} : { client_request_id: clientRequestId }),
  };
}
