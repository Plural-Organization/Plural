// When the organizations rail shows, and what it says when the hub has not given the list.
// A linked computer always has the rail: a hub that refuses or cannot be reached must not make the
// organizations vanish without a word, as if the account had none.

/** The rail shows for a linked account, answered or not, and for any list already held. */
export function showsRail(linked: boolean, organizations: unknown[] | null): boolean {
  return linked || organizations !== null;
}

/** Why the list is missing, to show on the rail with a way to ask again; null while there is nothing to say. */
export function railTrouble(linked: boolean, organizations: unknown[] | null, error: Error | null): string | null {
  if (!linked || organizations !== null || error === null) return null;
  return error.message.trim() || "the hub did not answer";
}
