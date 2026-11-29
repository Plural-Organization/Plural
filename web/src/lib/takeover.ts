/** The shell command that makes this computer the room's host, from a person's own link to the room (ADR 0019). */
export function takeoverCommand(address: string): string {
  return `plural-host host --takeover '${address.replaceAll("'", "'\\''")}'`;
}
