// Which relay a room or a computer is reached through: Plural's, and no other.

/** Plural's relay. PLURAL_RELAY in src/plural/protocol/relay.py must change with it. */
export const PLURAL_RELAY = "wss://relay.plrl.host";

/** Names that only ever mean this computer, for development and tests against a local relay: docs/development.md
 * names it relay.localtest.me, a public name for 127.0.0.1. */
const HERE = ["localhost", "127.0.0.1", "[::1]"];
const HERE_SUFFIXES = [".localhost", ".localtest.me"];

/** A link or a paired computer naming a relay that is not Plural's: nothing is sent there. */
export class ForeignRelay extends Error {
  readonly code = "foreign_relay";
  constructor(readonly host: string) {
    super(`This link points to another relay: ${host}. Only Plural's relay is used, so nothing was sent there.`);
  }
}

/** Throws unless the address is Plural's relay or on this computer (`ws://` or `wss://`). */
export function checkRelay(address: string): void {
  const url = new URL(address);
  if (url.protocol !== "wss:" && url.protocol !== "ws:") throw new Error("Not a relay address.");
  const here = HERE.includes(url.hostname) || HERE_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
  if (here || url.origin === PLURAL_RELAY) return;
  throw new ForeignRelay(url.host);
}
