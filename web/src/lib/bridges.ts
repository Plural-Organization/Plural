import { daemonAt } from "./daemon";

// The chat apps this computer can connect (`GET /v1/bridges`). The page keeps no list of services or of the
// fields each needs: this is the list, so a new service shows up here without a change to the page. The types
// and the calls are shared with the desktop app (`@plural/client`).
export type { BridgeField, BridgeLinks, BridgeOwner, BridgeProvider, BridgeState } from "@plural/client";

import type { BridgeProvider } from "@plural/client";

export function bridges(): Promise<BridgeProvider[]> {
  return daemonAt().bridges();
}

// Values go to the program on this computer. A blank secret keeps the one already saved.
export function saveBridge(id: string, values: Record<string, string>, enabled?: boolean): Promise<void> {
  return daemonAt().saveBridge(id, values, enabled);
}

export function removeBridge(id: string): Promise<void> {
  return daemonAt().removeBridge(id);
}

// Connects once with what is saved and what is typed, and says who the bot is. Nothing is saved.
export function testBridge(id: string, values: Record<string, string>): Promise<string> {
  return daemonAt().testBridge(id, values);
}

export function renewPairing(id: string): Promise<string> {
  return daemonAt().renewPairing(id);
}

export function removeOwner(id: string, person: string): Promise<void> {
  return daemonAt().removeOwner(id, person);
}
