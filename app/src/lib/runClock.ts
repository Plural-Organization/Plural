/** Times what the agent does, as the host's app sees it live. */
export class RunClock {
  private started: { run: string; at: number } | null = null;
  private live = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** The room answered: what was missed while away comes in a burst now, and its times mean nothing. */
  welcomed(): void {
    this.live = this.now() + 2_000;
    this.started = null;
  }

  begin(run: string): void {
    const at = this.now();
    this.started = at < this.live ? null : { run, at };
  }

  /** Whole seconds, or null for a run whose start was not seen. */
  end(run: string): number | null {
    const { started } = this;
    this.started = null;
    return started?.run === run ? Math.min(86_400, Math.round((this.now() - started.at) / 1_000)) : null;
  }
}
