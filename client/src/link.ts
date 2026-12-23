import { checkRelay } from "./relay";
import { trimEndChar } from "./trim";
export interface JoinLink {
  url: string;
  room: string;
  invite: string | null;
  token: string | null;
  join: string | null;
  /** The key this room's host proves (ADR 0037). Null: the room is not known to offer the sealed channel. */
  key: string | null;
  /** The pass of an earlier visit, beside a link the person has just opened: that link's own invite or token goes first, and this is the way back in. */
  back?: string;
}

const KEY = /^[A-Za-z0-9_-]{43}$/;

export function parseLink(raw: string): JoinLink {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("link must start with ws:// or wss://");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("link must start with ws:// or wss://");
  }
  // Every way into a room reads its link here: one through another relay goes nowhere.
  checkRelay(parsed.href);
  const room = trimEndChar(parsed.pathname, "/").split("/").pop() ?? "";
  if (room === "") {
    throw new Error("link has no room");
  }
  const key = parsed.searchParams.get("key");
  // Never joined as if it had none: that would send the invite to whoever answers.
  if (key !== null && !KEY.test(key)) {
    throw new Error("link has a damaged key");
  }
  return {
    url: `${parsed.protocol}//${parsed.host}${parsed.pathname}`,
    room,
    invite: parsed.searchParams.get("invite"),
    token: parsed.searchParams.get("token"),
    join: parsed.searchParams.get("join"),
    key,
  };
}
