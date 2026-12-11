/**
 * How long the host's preview waits before asking its dev server again, while nothing answers on its port.
 * An agent that opens the page and then starts the server, or a server that is slow to build, is not an error:
 * the page should come up by itself, so the asking is patient and gentle, and never stops.
 */
export const RETRY_FIRST_MS = 1500;
export const RETRY_LONGEST_MS = 6000;

export function nextRetry(waited: number): number {
  return Math.min(Math.round(waited * 1.5), RETRY_LONGEST_MS);
}
