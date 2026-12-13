// The computers this browser controls (ADR 0020): its own key, the computers it was paired with, and a pairing
// link on its way through sign-in. Browser only: a device is a page that holds a key the computer paired.
// The storage names are the first web client's, so a computer paired there stays paired.
import { base64url, type DeviceKey, type PairedComputer } from "@plural/client";
import { signingKey } from "./keystore";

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
export function deviceKey(): Promise<CryptoKeyPair> {
  return signingKey(KEY, "This browser is too old to control a computer. Use a recent Chrome, Edge, Safari or Firefox over https.");
}

/** This browser's key, when the computer known by `hostKey` paired it: there it has host rights (ADR 0039). */
export async function hostDevice(hostKey: string): Promise<DeviceKey | null> {
  return pairedComputers().some((computer) => computer.key === hostKey) ? offeredDevice() : null;
}

/** This browser's key and name, offered to any host: a host whose computer does not know it asks there whether to
 * pair it, if this is its own account, and ignores it otherwise. */
export async function offeredDevice(): Promise<DeviceKey> {
  const { publicKey, privateKey } = await deviceKey();
  return { key: base64url(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey))), privateKey, name: deviceName(navigator.userAgent) };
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
