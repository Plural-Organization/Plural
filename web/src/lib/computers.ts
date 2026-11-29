// The computers this browser controls (ADR 0020): its own key, the computers it was paired with, and a
// pairing link on its way through sign-in.

import { base64url, type PairedComputer } from "@plural/client";
import { accountsEnabled } from "./accounts";
import { keyStore } from "./team";

// Off until the accounts service, the relay and the host that serve it are out.
export const remoteEnabled: boolean = accountsEnabled && (import.meta.env.VITE_REMOTE as string | undefined) === "true";

const LIST = "plural.computers";
const PAIRING = "plural.pairing";
const KEY = "remote-device";

let held: string | null = null;

/** Moves a pairing link's secret out of the address and keeps it for this tab, so that it survives the
 * trip to sign in without ever being sent to a server. */
export function takePairing(location: Pick<Location, "hash" | "pathname" | "search">, history: Pick<History, "replaceState">): void {
  if (!location.hash.startsWith("#pair=")) return;
  held = location.hash;
  try {
    sessionStorage.setItem(PAIRING, location.hash);
  } catch {
    // A browser that keeps nothing still has it in memory until the page leaves.
  }
  history.replaceState(null, "", location.pathname + location.search);
}

export function pendingPairing(): string | null {
  try {
    return sessionStorage.getItem(PAIRING) ?? held;
  } catch {
    return held;
  }
}

export function forgetPairing(): void {
  held = null;
  try {
    sessionStorage.removeItem(PAIRING);
  } catch {
    return;
  }
}

const isComputer = (value: unknown): value is PairedComputer => {
  const found = value as Partial<PairedComputer> | null;
  return typeof found?.machine === "string" && typeof found.key === "string" && typeof found.relay === "string" && typeof found.name === "string";
};

export function pairedComputers(): PairedComputer[] {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(LIST) ?? "[]");
    return Array.isArray(found) ? found.filter(isComputer) : [];
  } catch {
    return [];
  }
}

function keep(computers: PairedComputer[]): PairedComputer[] {
  try {
    localStorage.setItem(LIST, JSON.stringify(computers));
  } catch {
    // Kept for this visit only.
  }
  return computers;
}

export function rememberComputer({ machine, key, relay, name }: PairedComputer): PairedComputer[] {
  return keep([{ machine, key, relay, name }, ...pairedComputers().filter((item) => item.machine !== machine)]);
}

export function forgetComputer(machine: string): PairedComputer[] {
  return keep(pairedComputers().filter((item) => item.machine !== machine));
}

/** This browser's key for controlling computers, made once. The private half cannot be exported. */
export async function deviceKey(): Promise<CryptoKeyPair> {
  const saved = await keyStore<CryptoKeyPair | undefined>("readonly", (store) => store.get(KEY) as IDBRequest<CryptoKeyPair | undefined>);
  if (saved) return saved;
  let made: CryptoKeyPair;
  try {
    made = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  } catch {
    throw new Error("This browser is too old to control a computer. Use a recent Chrome, Edge, Safari or Firefox over https.");
  }
  await keyStore("readwrite", (store) => store.put(made, KEY));
  return made;
}

/** What the computer's pairing dialog shows for this browser: the start of its public key. */
export async function deviceFingerprint(): Promise<string> {
  const { publicKey } = await deviceKey();
  return base64url(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey))).slice(0, 8);
}

export function deviceName(agent: string): string {
  const system = /iPhone|iPad|Android|Mac|Windows|Linux/.exec(agent)?.[0] ?? "Browser";
  const browser = /Edg|Firefox|Chrome|Safari/.exec(agent)?.[0]?.replace("Edg", "Edge");
  return browser === undefined ? system : `${system} · ${browser}`;
}
