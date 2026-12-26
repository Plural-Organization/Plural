// A link to another agent's session on the person's own computer: `…/app/#continue=codex:<id>` on the web,
// `plural://open#continue=…` for the desktop app. Plural's connector gives one to Claude Code or Codex when the
// person asks there to go on in Plural. It holds the session's id and nothing of what was said, and opens nothing
// by itself: the app shows which session it is and waits for the person.

const SESSION = /^(claude-code|codex|pi):[A-Za-z0-9_.-]{1,100}$/;

/** The session a link names after `#`, or "" for none. */
export function continuedBy(hash: string): string {
  const id = new URLSearchParams(hash.replace(/^#/, "")).get("continue")?.trim() ?? "";
  return SESSION.test(id) ? id : "";
}

/** The link for the desktop app. */
export function appContinueLink(id: string): string {
  return `plural://open#continue=${encodeURIComponent(id)}`;
}
