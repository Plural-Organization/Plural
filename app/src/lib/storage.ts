// A browser set to block a page's data throws on the mere mention of its storage, which left the page blank. What the
// app keeps then lives in memory until the tab closes. Imported first (main.tsx): other modules read as they load.

class MemoryStorage implements Storage {
  private readonly kept = new Map<string, string>();
  get length(): number {
    return this.kept.size;
  }
  key = (at: number): string | null => [...this.kept.keys()][at] ?? null;
  getItem = (key: string): string | null => this.kept.get(key) ?? null;
  setItem = (key: string, value: string): void => void this.kept.set(key, String(value));
  removeItem = (key: string): void => void this.kept.delete(key);
  clear = (): void => this.kept.clear();
}

export function replaceBlockedStorage(page: object): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      void (page as Window)[name];
    } catch {
      Object.defineProperty(page, name, { configurable: true, value: new MemoryStorage() });
    }
  }
}

replaceBlockedStorage(globalThis);
