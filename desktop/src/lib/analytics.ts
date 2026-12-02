// The page's side of usage data. The page never talks to PostHog: it names an event with a few
// fixed values, and the main process checks it against electron/analytics-schema.ts, adds who is
// sending, and sends it, or drops it when the person turned usage data off. Never pass message
// text, file names, paths, commands, room ids or links here; the types only allow what is listed.
import type { Command, Projection } from "@plural/client";
import { useSyncExternalStore } from "react";
import type { HeardFrom } from "../../electron/analytics-schema";
import { desktop, type AnalyticsStatus } from "~/platform";

export { HEARD_FROM, type HeardFrom } from "../../electron/analytics-schema";

type Role = "host" | "participant" | "viewer";

export type Events = {
  onboarding_step_completed: { step: "welcome" | "engine" | "account" | "ai" | "connectors" | "done" };
  prompt_sent: { role: Role; people: number };
  agent_replied: Record<string, never>;
  invite_created: { role: Role };
  guest_joined: { people: number };
  mission_control_opened: Record<string, never>;
  quick_prompt_used: Record<string, never>;
  settings_changed: { setting: string };
};

export function track<Name extends keyof Events>(name: Name, ...[properties]: Events[Name] extends Record<string, never> ? [] : [Events[Name]]): void {
  try {
    window.plural?.track(name, properties);
  } catch {
    // Usage data never gets in the way.
  }
}

const lastSetting = new Map<string, number>();

/** A setting changed; only its key is sent, never its value. A slider dragged counts once. */
export function trackSetting(...settings: string[]): void {
  const now = Date.now();
  for (const setting of settings) {
    if (now - (lastSetting.get(setting) ?? 0) < 5_000) continue;
    lastSetting.set(setting, now);
    track("settings_changed", { setting });
  }
}

export function asRole(role: string | undefined): Role | null {
  return role === "host" || role === "participant" || role === "viewer" ? role : null;
}

// What the person chose, read once from the main process and kept here for every component.
let status: AnalyticsStatus | null = null;
const listeners = new Set<() => void>();
let asked = false;

function publish(next: AnalyticsStatus | null): void {
  status = next;
  listeners.forEach((listener) => listener());
}

function ask(): void {
  if (asked || window.plural === undefined) return;
  asked = true;
  void desktop()
    .analytics()
    .then(publish)
    .catch(() => undefined);
}

export function useAnalytics(): AnalyticsStatus | null {
  ask();
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );
}

export async function setAnalytics(on: boolean): Promise<void> {
  publish(await desktop().setAnalytics(on));
}

export async function setHeardFrom(answer: HeardFrom | null): Promise<void> {
  await desktop().analyticsHeard(answer);
  if (status !== null) publish({ ...status, heardFrom: answer });
}

/** The first run is over: the main process sends app_first_run once, if the person said OK. */
export function firstRunDone(): void {
  void desktop()
    .analyticsFirstRun()
    .catch(() => undefined);
}

export const PRIVACY_URL = "https://plrl.host/privacy";

/** The people connected to a session right now, the agent not counted. */
export function peopleIn(projection: Projection): number {
  return Object.values(projection.state.participants).filter((person) => person.connected).length;
}

/** What a command the host accepted says about use: only its kind, a role, and a head count. */
export function trackCommand(command: Command, projection: Projection): void {
  const role = asRole(projection.me?.role);
  if (command.type === "prompt.submit" && role !== null) track("prompt_sent", { role, people: peopleIn(projection) });
  else if (command.type === "invite.create") track("invite_created", { role: asRole(command.role ?? "participant") ?? "participant" });
}
