export class DaemonError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly linkedEmail: string | null = null,
    readonly reason: string | null = null,
    /** The files a name could mean (`several_files`). */
    readonly matches: string[] = [],
  ) {
    super(message);
  }
}

const REASONS: Record<string, string> = {
  no_session: "This computer no longer has that session.",
  folder_missing: "The folder this session worked in is gone, so it cannot be continued here.",
  no_ticket: "Sign in again, then retry.",
  signin: "Sign in to Plural to use this computer.",
  accounts_unreachable: "Plural accounts cannot be reached right now.",
  ticket_used: "Try again.",
  not_linked: "Plural on this computer is not signed in. Run plural login.",
  no_folder_dialog: "This computer cannot show a folder dialog. Start the room from the terminal instead.",
  too_many_rooms: "Too many rooms are open on this computer. Close one first.",
  unknown_folder: "Choose the folder again.",
  agent_not_ready: "That agent is not ready yet. Finish its setup first.",
  denied: "That was not allowed on the computer.",
  remote_off: "Turn remote access on first.",
  bad_link: "This page cannot take the host over from this link. Reload the room and try again.",
  local_only: "Only the apps on this computer may do that.",
  session_busy: "A host on this computer still serves that session. Stop it first.",
  bad_folder: "That is not a folder on this computer.",
  no_worktrees: "Plural on this computer is too old to start a session in its own worktree, so nothing was started. Update Plural, then run plural stop: it starts again with the new version.",
  not_written: "This computer could not write that file. Check that it is not read-only.",
  host_too_old: "Plural on this computer is too old to share a room, so nothing was shared. Update Plural, then run plural stop: it starts again with the new version.",
};

export function daemonMessage(error: DaemonError, signedInAs: string | null = null): string {
  if (error.code === "bad_ticket") {
    // A ticket the computer cannot verify was signed by another accounts service than the one it is
    // linked to; that is not an expired sign-in and signing in again does not help.
    return error.reason === "expired" ? "Your sign-in expired. Try again." : "Plural on this computer is linked through a different Plural accounts service than this page uses. Run plural login again against the same one.";
  }
  if (error.code === "wrong_account") {
    const linked = error.linkedEmail ?? "another account";
    return signedInAs === null ? `Plural on this computer belongs to ${linked}.` : `Plural on this computer belongs to ${linked}, and you are signed in as ${signedInAs}.`;
  }
  return REASONS[error.code] ?? error.message;
}

// What the daemon puts in an error answer: `{ error: { code, message, ...extra } }`.
export function errorFrom(status: number, body: unknown): DaemonError {
  const found = (typeof body === "object" && body !== null ? (body as { error?: Record<string, unknown> }).error : undefined) ?? {};
  const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
  const matches = Array.isArray(found["matches"]) ? found["matches"].filter((item): item is string => typeof item === "string") : [];
  return new DaemonError(status, text(found["code"]) ?? "failed", text(found["message"]) ?? "Something went wrong.", text(found["linked_email"]), text(found["reason"]), matches);
}
