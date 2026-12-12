// Whether the relay can read a room (ADR 0037), as the app and the terminal show it.
import type { Participant, SessionState } from "./protocol";

export interface RoomSeal {
  /** Everything said here is sealed between each person and the host. */
  sealed: boolean;
  /** Who is here without the channel: the host tells them everything in plain text, so the relay reads the room. */
  open: Participant[];
}

/** `hostKey`: what this client saw the host prove; null when its own connection is not sealed. */
export function roomSeal(state: SessionState, hostKey: string | null): RoomSeal {
  // A host from before the mark says nothing of anyone, which reads as open, and rightly: it does not know.
  const open = Object.values(state.participants).filter((person) => person.connected && person.sealed !== true);
  return { sealed: hostKey !== null && open.length === 0, open };
}

const GROUPS = 4;
const DIGITS = 5;

/** A host's key as four groups of digits, short enough to read aloud and too long to find another key for. */
export async function hostCode(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`plural-host-code:1\n${key}`)));
  const number = digest.reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n) % 10n ** BigInt(GROUPS * DIGITS);
  return number.toString().padStart(GROUPS * DIGITS, "0").match(/\d{5}/g)!.join(" ");
}
