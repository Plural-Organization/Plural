// Reading what someone pasted to join a session. People share Plural links three ways: the room's
// own address (wss://…), the web app's address with the room in #join=, or the command line
// `plural join <link>`. All three come down to one JoinLink.
import { parseLink, type JoinLink } from "@plural/client";

export type Access =
  /** A one-off or reusable pass from an invite: lets the person straight in. */
  | "invite"
  /** The room's own link: the host decides who comes in, unless the room is open. */
  | "room"
  /** A pass this computer was given before: rejoins as the same person. */
  | "pass";

export interface ReadLink {
  link: JoinLink;
  access: Access;
  /** Where the room is served from, as a person would read it. */
  where: string;
  /** The relay (anywhere on the internet) or a computer on this network. */
  reach: "relay" | "local" | "here";
}

export function unwrap(raw: string): string {
  const text = raw
    .trim()
    .replace(/^plural\s+join\s+/i, "")
    .replace(/^["'<]|["'>]$/g, "")
    .trim();
  // A link copied from a terminal box arrives wrapped over lines, with the box's border in between.
  if (/^wss?:\/\//i.test(text)) return text.replace(/[\s│┃|]+/g, "");
  if (!/^https?:\/\//i.test(text)) return text;
  try {
    return sharedOnLoad(new URL(text)) || text;
  } catch {
    return text;
  }
}

/** What this page can say about a link before reading it: a browser page over https cannot open a plain ws:// room. */
export function blockedByMixedContent(link: string, protocol: string): boolean {
  return protocol === "https:" && link.startsWith("ws://");
}

/** The web app's address for a room. After `#`, a browser keeps it to itself: the web server never sees the pass. */
export function webLink(page: Pick<Location, "origin" | "pathname">, link: string): string {
  return `${page.origin}${page.pathname}#join=${encodeURIComponent(link)}`;
}

/** The link a page was opened with, to offer it in the join form: `#join=`, or `?join=` from before. */
export function sharedOnLoad(location: Pick<Location, "search" | "hash">): string {
  return new URLSearchParams(location.hash.slice(1)).get("join") ?? new URLSearchParams(location.search).get("join") ?? "";
}

/** The same page with nothing shared in its address, so a reload or a copied address does not carry the pass along. */
export function withoutShared(location: Pick<Location, "pathname" | "search" | "hash">): string {
  const query = new URLSearchParams(location.search);
  query.delete("join");
  const rest = query.toString();
  const hash = new URLSearchParams(location.hash.slice(1)).has("join") ? "" : location.hash;
  return `${location.pathname}${rest === "" ? "" : `?${rest}`}${hash}`;
}

/** The host of a link as a person reads it, or the text itself when it is no link. */
export function hostOf(url: string): string {
  try {
    return new URL(url.replace(/^ws/, "http")).host;
  } catch {
    return url;
  }
}

// An invite to a v1 team (ADR 0032): `plural team join <code> …`, or a link with ?team= and ?relay=.
function teamInvite(text: string): boolean {
  if (/(^|\s)team\s+join\s/.test(text)) return true;
  try {
    const url = new URL(text);
    return url.searchParams.has("team") && url.searchParams.has("relay");
  } catch {
    return false;
  }
}

export function readLink(raw: string, protocol = ""): ReadLink {
  const text = unwrap(raw);
  if (text === "") throw new Error("Paste the link the host sent you.");
  if (teamInvite(text)) throw new Error("This is an invite to a Plural team. Teams are now organizations: ask for an invite to the organization.");
  if (blockedByMixedContent(text, protocol)) throw new Error("This page is served over https, so the browser blocks plain ws:// links. Ask the host to share the room through a relay.");
  if (/^https?:\/\//i.test(text)) throw new Error("This web address does not hold a Plural room. Ask the host for an invite link.");
  let link: JoinLink;
  try {
    link = parseLink(text);
  } catch {
    throw new Error("That is not a Plural link. Invite links start with wss:// or https://plrl.host.");
  }
  const host = new URL(link.url.replace(/^ws/, "http")).host;
  const here = /^(localhost|127\.|\[::1\])/.test(host);
  const local = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?)/.test(host) || host.endsWith(".local");
  return {
    link,
    access: link.token ? "pass" : link.invite ? "invite" : "room",
    where: host,
    reach: here ? "here" : local ? "local" : "relay",
  };
}

/** Whether pasted text looks like it is meant to be a Plural link, for reading the clipboard. */
export function looksLikeLink(text: string, protocol = ""): boolean {
  try {
    readLink(text, protocol);
    return true;
  } catch {
    return false;
  }
}

/** A link that joins again: the pass this computer holds if it has one, the original otherwise. */
export function linkText(link: JoinLink): string {
  const url = new URL(link.url);
  if (link.token) url.searchParams.set("token", link.token);
  else if (link.invite) url.searchParams.set("invite", link.invite);
  if (!link.token && link.join) url.searchParams.set("join", link.join);
  if (link.key) url.searchParams.set("key", link.key);
  return url.toString();
}
