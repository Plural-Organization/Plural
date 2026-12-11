import { ATTACHED_NOTICE, type FeedItem } from "@plural/client";

/**
 * Whether a room is still at its start: nothing said in it, nothing running, and the host has sent what it has.
 * The start has its own screen (the greeting, the wallpaper, the box in the middle). A file attached before the
 * first prompt is the person getting ready to ask, not the conversation, so it does not end the start.
 */
export function atStart(items: readonly FeedItem[], running: boolean, ready: boolean): boolean {
  return ready && !running && items.every((item) => item.kind === "banner" || (item.kind === "notice" && item.code === ATTACHED_NOTICE));
}
