import type { Command } from "./protocol";

const REFRESH_MS = 3000;
const IDLE_MS = 2500;

/**
 * Tells the room this person is typing: once when they start, again every few seconds while they go on,
 * and that they stopped when the box empties, a command starts, they stay quiet a moment, or they send.
 */
export class TypingGate {
  private on = false;
  private sentAt = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (command: Command) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** The box now holds `text`. */
  activity(text: string): void {
    if (text.trim() === "" || text.startsWith("/")) {
      this.stop();
      return;
    }
    const now = this.now();
    if (!this.on || now - this.sentAt > REFRESH_MS) {
      this.on = true;
      this.sentAt = now;
      this.send({ type: "presence.typing", typing: true });
    }
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
  }

  stop(): void {
    if (this.idle !== null) {
      clearTimeout(this.idle);
      this.idle = null;
    }
    if (this.on) {
      this.on = false;
      this.send({ type: "presence.typing", typing: false });
    }
  }

  /** The view is going away: the idle timer is dropped, and the room is told if it still thinks they type. */
  dispose(): void {
    this.stop();
  }
}
