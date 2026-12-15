// A page that did not load in the preview's frame. The desktop app's main process sees a frame fail
// and says which address and Chromium's number for why; this decides whether it was the preview.

/** Chromium's ERR_BLOCKED_BY_RESPONSE: the site's own headers forbid the frame (X-Frame-Options, frame-ancestors). */
export const FRAMING_FORBIDDEN = -27;

/**
 * The reason to show for the preview at `address`, or null when the failed frame is not it.
 * A site may send its visitors on to another name of its own (www, a country's), so while the
 * preview is still loading any frame that fails is taken for it; once it has loaded, only its own.
 */
export function refusalOf(address: string, failedUrl: string, code: number, loading: boolean): number | null {
  let site: string;
  let failed: string;
  try {
    site = new URL(address).host;
    failed = new URL(failedUrl).host;
  } catch {
    return null;
  }
  return failed === site || loading ? code : null;
}
