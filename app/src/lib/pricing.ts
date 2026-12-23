// A rough price for what a session spent, from Anthropic's list prices per million tokens.
// Only Claude models are known; anything else has no estimate. Reads and writes to the prompt
// cache follow Anthropic's usual ratios (0.1x and 1.25x of input) unless a model says otherwise.
import type { UsageLine } from "@plural/client";
import { trackSetting } from "~/lib/analytics";

interface Price {
  input: number;
  output: number;
  cacheRead?: number;
}

// Matched in order, so the more specific names come first.
const PRICES: [RegExp, Price][] = [
  [/fable-5-2|mythos-5-2/, { input: 8, output: 40, cacheRead: 0.2 }],
  [/fable-5-1|mythos-5-1/, { input: 10, output: 50, cacheRead: 0.25 }],
  [/fable-5|mythos-5/, { input: 10, output: 50 }],
  [/opus-5-[56]/, { input: 4, output: 20, cacheRead: 0.2 }],
  [/opus-(5|4-[5-9])/, { input: 5, output: 25 }],
  [/opus-4|opus-3/, { input: 15, output: 75 }],
  [/sonnet-5-[56]/, { input: 2, output: 10, cacheRead: 0.1 }],
  [/sonnet-5/, { input: 2, output: 10 }],
  [/sonnet-[34]/, { input: 3, output: 15 }],
  [/haiku-5-5/, { input: 0.1, output: 0.5 }],
  [/haiku-4/, { input: 1, output: 5 }],
  [/haiku-3-5/, { input: 0.8, output: 4 }],
];

export function priceOf(model: string): Price | null {
  const name = model.toLowerCase().replace(/\./g, "-");
  if (!name.includes("claude") && !/(opus|sonnet|haiku|fable|mythos)-\d/.test(name)) return null;
  return PRICES.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** The estimate in dollars, or null for a model without a known price. */
export function costOf(line: UsageLine): number | null {
  const price = priceOf(line.model);
  if (price === null) return null;
  const usage = line.usage;
  const read = price.cacheRead ?? price.input * 0.1;
  return (usage.input_tokens * price.input + usage.output_tokens * price.output + usage.cache_read_tokens * read + usage.cache_write_tokens * price.input * 1.25) / 1_000_000;
}

export function dollars(amount: number): string {
  if (amount === 0) return "$0";
  if (amount < 0.01) return "<$0.01";
  return `$${amount < 10 ? amount.toFixed(2) : amount.toFixed(1)}`;
}

/** Each room's spending limit, kept on this computer. */
const BUDGET_KEY = (room: string) => `plural.desktop.budget.${room}`;

/** The spending alert for sessions with no budget of their own, set in Settings > Usage. */
const DEFAULT_BUDGET_KEY = "plural.desktop.budget-default";

function stored(key: string): number | null {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

// Kept for a room whose limit was taken away: with nothing kept, the default one would come back.
const NO_LIMIT = "none";

function hasNoLimit(room: string): boolean {
  try {
    return localStorage.getItem(BUDGET_KEY(room)) === NO_LIMIT;
  } catch {
    return false;
  }
}

/** A room's own budget, none when it was taken away, or the default one when nothing was chosen for it. */
export function readBudget(room: string): number | null {
  return hasNoLimit(room) ? null : (stored(BUDGET_KEY(room)) ?? readDefaultBudget());
}

export function readDefaultBudget(): number | null {
  return stored(DEFAULT_BUDGET_KEY);
}

export function writeDefaultBudget(value: number | null): void {
  trackSetting("budget");
  try {
    if (value === null) localStorage.removeItem(DEFAULT_BUDGET_KEY);
    else localStorage.setItem(DEFAULT_BUDGET_KEY, String(value));
  } catch {
    // Applies until the window closes.
  }
}

export function writeBudget(room: string, value: number | null): void {
  try {
    localStorage.setItem(BUDGET_KEY(room), value === null ? NO_LIMIT : String(value));
  } catch {
    // Applies until the window closes.
  }
}
