// The page names an event with a few fixed values and delegates it to its shell. Desktop checks
// and sends from the trusted main process; the browser checks and sends from browserAnalytics.
// Never pass message text, file names, paths, commands, room ids or links here; the types only
// allow what is listed.
import type { Command, Projection } from "@plural/client";
import { useEffect, useSyncExternalStore } from "react";
import { modelFamily, type HeardFrom, type Place, type SessionAction } from "./analytics-schema";
import { teamAction } from "./teamActions";
import { shell, type AnalyticsStatus } from "~/platform";

export { HEARD_FROM, type HeardFrom } from "./analytics-schema";

type Role = "host" | "participant" | "viewer";

export type Events = {
  onboarding_step_completed: { step: "welcome" | "engine" | "account" | "ai" | "import" | "done" };
  app_active: Record<string, never>;
  prompt_sent: { role: Role; people: number; files: number; model_family: string; mode: string };
  agent_replied: Record<string, never>;
  agent_run_ended: { result: string; model_family: string; people: number; seconds?: number };
  approval_answered: { decision: string; role: Role };
  mode_changed: { mode: string };
  session_action: { action: SessionAction; role: Role };
  team_action: { area: string; action: string };
  place_opened: { place: Place };
  app_problem: { kind: "view" | "hub" | "other" };
  invite_created: { role: Role };
  guest_joined: { people: number };
  guest_prompted: { people: number };
  room_joined: { role: Role; via: "link" };
  mission_control_opened: Record<string, never>;
  quick_prompt_used: Record<string, never>;
  settings_changed: { setting: string };
};

export function track<Name extends keyof Events>(name: Name, ...[properties]: Events[Name] extends Record<string, never> ? [] : [Events[Name]]): void {
  try {
    shell().track(name, properties);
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
  if (asked) return;
  asked = true;
  void shell()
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
  publish(await shell().setAnalytics(on));
}

export async function setHeardFrom(answer: HeardFrom | null): Promise<void> {
  await shell().analyticsHeard(answer);
  if (status !== null) publish({ ...status, heardFrom: answer });
}

/** The first run is over: the main process sends app_first_run once, if the person said OK. */
export function firstRunDone(): void {
  void shell()
    .analyticsFirstRun()
    .catch(() => undefined);
}

export const PRIVACY_URL = "https://plrl.host/privacy";

/** The people connected to a session right now, the agent not counted. */
export function peopleIn(projection: Projection): number {
  return Object.values(projection.state.participants).filter((person) => person.connected).length;
}

// What an accepted command is counted as, when its kind alone says it.
const ACTIONS: Partial<Record<NonNullable<Command["type"]>, SessionAction>> = {
  "chat.send": "chat_sent",
  "run.abort": "run_stopped",
  "queue.cancel": "prompt_unqueued",
  "proposal.decide": "proposal_answered",
  "access.decide": "access_answered",
  "question.answer": "question_answered",
  "session.fork": "session_forked",
  "files.restore": "files_restored",
  "context.compact": "context_compacted",
  "command.run": "command_run",
  "peer.ask": "colleague_asked",
  "helper.set": "helper_set",
  "host.handover_offer": "handover_offered",
  "briefing.request": "briefing_asked",
  "preview.set": "preview_shared",
  "board.open": "board_opened",
  "mcp.add": "mcp_added",
  "skills.install": "skill_installed",
  "plugins.create": "plugin_created",
  "agents.create": "agent_created",
  "policy.add": "rule_added",
};

/** What a command the host accepted says about use: only its kind, a fixed choice in it, a role, and a head count. */
export function trackCommand(command: Command, projection: Projection): void {
  const role = asRole(projection.me?.role);
  const { type } = command;
  if (type === "invite.create") return track("invite_created", { role: asRole(command.role ?? "participant") ?? "participant" });
  if (role === null || type === undefined) return;
  if (type === "prompt.submit") {
    const { agent, permission_mode: mode } = projection.state;
    track("prompt_sent", { role, people: peopleIn(projection), files: command.attachments?.length ?? 0, model_family: modelFamily(agent), mode });
  } else if (type === "approval.respond") track("approval_answered", { decision: command.decision, role });
  else if (type === "session.set_permission_mode") track("mode_changed", { mode: command.mode });
  else if (type === "join.decide") track("session_action", { action: command.decision === "deny" ? "guest_refused" : "guest_admitted", role });
  else {
    const action = ACTIONS[type];
    if (action !== undefined) track("session_action", { action, role });
  }
}

// Text that is saved while it is typed is one edit, not one per save.
const EDIT_MS = 10 * 60_000;
const lastEdit = new Map<string, number>();

/** A call to the hub or the engine that went through, counted when it is something a person did in their organization. */
export function trackTeam(request: { method: string; path: string; body?: unknown }, status: number): void {
  if (status < 200 || status >= 300) return;
  const found = teamAction(request);
  if (found === null) return;
  const { area, action } = found;
  if (action === "page_edited" || action === "edited") {
    const now = Date.now();
    if (now - (lastEdit.get(area) ?? -EDIT_MS) < EDIT_MS) return;
    lastEdit.set(area, now);
  }
  track("team_action", { area, action });
}

/** Counts a part of the app when it comes on screen. */
export function useOpened(place: Place, open = true): void {
  useEffect(() => {
    if (open) track("place_opened", { place });
  }, [place, open]);
}

const ACTIVE = "plural.active-day";

/** Once for each day the app is looked at. An app that stays open for a week is opened once, and used on seven days. */
export function watchActive(): void {
  const look = () => {
    if (document.hidden || !document.hasFocus()) return;
    const now = new Date();
    const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    try {
      if (localStorage.getItem(ACTIVE) === day) return;
      localStorage.setItem(ACTIVE, day);
    } catch {
      return;
    }
    track("app_active");
  };
  window.addEventListener("focus", look);
  document.addEventListener("visibilitychange", look);
  look();
}
