// Reading what someone pasted to join a session. People share Plural links three ways: the room's
// own address (wss://…), the web app's address with the room in ?join=, or the command line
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
  if (!/^https?:\/\//i.test(text)) return text;
  try {
    return new URL(text).searchParams.get("join") ?? text;
  } catch {
    return text;
  }
}

export function readLink(raw: string): ReadLink {
  const text = unwrap(raw);
  if (text === "") throw new Error("Paste the link the host sent you.");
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
export function looksLikeLink(text: string): boolean {
  try {
    readLink(text);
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
  return url.toString();
}
