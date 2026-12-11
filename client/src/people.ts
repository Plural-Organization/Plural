import type { Participant, SessionState } from "./protocol";

/** The seat can go to someone who is here and may write, while no other offer stands. */
export function canHandOver(state: SessionState, person: Participant, isHost: boolean): boolean {
  return isHost && state.handover === null && person.role === "participant" && person.connected;
}

/** Only a participant can be named to approve for the host: a viewer cannot prompt, the host needs no naming. */
export function canBeApprover(person: Participant): boolean {
  return person.role === "participant";
}

/** The host may trust a participant who is here: what their own prompts start runs as in danger mode. */
export function canBeTrusted(person: Participant): boolean {
  return person.role === "participant" && person.connected;
}

/** Whether the host trusts this person, for a mark everyone in the room sees. */
export function isTrusted(state: SessionState, personId: string | null): boolean {
  return personId !== null && (state.trusted ?? []).includes(personId);
}
