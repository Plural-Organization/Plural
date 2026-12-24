// Reading what a read-only draft came to from the events of the room it ran in (ADR 0026).
import type { Event } from "@plural/client";

/** Follows the events of one draft, or of any prompt with a request id: its prompt by the request id it was given, its run, and what the agent last said. */
export class DraftWatch {
  private prompt: string | null = null;
  private run: string | null = null;
  private said = "";

  constructor(private readonly requestId: string) {}

  /** The draft once its run is over, or a reason there is none; null while it goes on. */
  feed(event: Event): { text: string } | { error: string } | null {
    if (event.type === "prompt.accepted" && event.client_request_id === this.requestId) this.prompt = event.prompt_id;
    else if (event.type === "run.started" && this.prompt !== null && event.prompt_id === this.prompt) this.run = event.run_id;
    else if (event.type === "message.ended" && this.run !== null && event.run_id === this.run && event.text.trim() !== "") this.said = event.text.trim();
    else if (event.type === "run.ended" && this.run !== null && event.run_id === this.run) {
      if (event.reason === "stop" && this.said !== "") return { text: this.said };
      return { error: event.error ?? (event.reason === "stop" ? "The agent wrote nothing." : "The run did not finish.") };
    }
    return null;
  }
}
