// Every `plural-host` command starts a Python process that takes about half a second of a core
// before it does anything. The page asks for the same answers from several places at once (start-up,
// window focus, a timer, after each session started), so equal asks share one process, and a fresh
// answer is reused for a moment.

/** One call at a time per key; a result younger than `ttlMs` is handed out again. `forget` drops it. */
export function coalesce<T>(work: () => Promise<T>, ttlMs: number): { (): Promise<T>; forget(): void } {
  let running: Promise<T> | null = null;
  let value: { at: number; result: T } | null = null;
  const call = (): Promise<T> => {
    if (value !== null && Date.now() - value.at < ttlMs) return Promise.resolve(value.result);
    if (running !== null) return running;
    const started = work().then(
      (result) => {
        if (running === started) value = { at: Date.now(), result };
        return result;
      },
      (error: unknown) => {
        throw error;
      },
    );
    running = started;
    const clear = () => {
      if (running === started) running = null;
    };
    started.then(clear, clear);
    return started;
  };
  call.forget = () => {
    value = null;
    running = null;
  };
  return call;
}

/** At most `limit` of the tasks run together; the rest wait their turn. */
export function limiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

/** Engine commands running together: more than this only make each other slower. */
export const engineSlots = limiter(2);

const readers: (() => void)[] = [];
/** Cached answers about the engine, dropped together when something changes them. */
export function cached<T>(work: () => Promise<T>, ttlMs: number): () => Promise<T> {
  const call = coalesce(work, ttlMs);
  readers.push(call.forget);
  return call;
}
export function forgetAnswers(): void {
  readers.forEach((forget) => forget());
}
