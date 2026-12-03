import type { Participant, SessionState } from "./protocol";

/** The seat can go to someone who is here and may write, while no other offer stands. */
export function canHandOver(state: SessionState, person: Participant, isHost: boolean): boolean {
  return isHost && state.handover === null && person.role === "participant" && person.connected;
}

/** Only a participant can be named to approve for the host: a viewer cannot prompt, the host needs no naming. */
export function canBeApprover(person: Participant): boolean {
  return person.role === "participant";
}
