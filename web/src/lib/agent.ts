import { daemonAt } from "./daemon";

// The agent a computer runs, as the Plural program on it reports it (`GET /v1/agent`). The page keeps
// no list of providers: this is the list. The types and the calls are shared with the desktop app
// (`@plural/client`).
export type { AgentCatalog, AgentChoice, AgentProvider as Provider, AgentTool as Tool, KeyFacts, LocalServer, Readiness, ReadinessState } from "@plural/client";

import type { AgentCatalog, AgentChoice, AgentTool as Tool } from "@plural/client";

export function agentCatalog(): Promise<AgentCatalog> {
  return daemonAt().agentCatalog();
}

// Makes a complete choice this computer's agent.
export function saveAgent(agent: AgentChoice): Promise<void> {
  return daemonAt().saveAgent(agent);
}

// The key goes to the program on this computer and is never sent back.
export function saveKey(preset: string, key: string): Promise<void> {
  return daemonAt().saveKey(preset, key);
}

export function forgetKey(preset: string): Promise<void> {
  return daemonAt().forgetKey(preset);
}

export function testAgent(choice: AgentChoice, key?: string): Promise<{ message: string }> {
  return daemonAt().testAgent(choice, key);
}

export function installTool(tool: Tool): Promise<void> {
  return daemonAt().installTool(tool);
}

export function installExtra(extra: string): Promise<void> {
  return daemonAt().installExtra(extra);
}

// Opens a terminal on that computer running the CLI's own sign-in.
export function signIn(tool: Tool): Promise<{ command: string }> {
  return daemonAt().signIn(tool);
}

// Switches a room the program on this computer is running.
export function setRoomAgent(room: string, agent: AgentChoice): Promise<{ agent: string }> {
  return daemonAt().setRoomAgent(room, agent);
}

export async function runningRooms(): Promise<{ rooms: { room: string; agent: string }[] }> {
  return { rooms: (await daemonAt().rooms()) ?? [] };
}
