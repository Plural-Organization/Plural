import posthog, { type CaptureResult } from "posthog-js";
import type { Command, Event } from "@plural/client";

// The one place the web client talks to PostHog. It runs only on plrl.host, so a self-hosted or local copy sends
// nothing. No cookies or browser storage, no recording of clicks or screens: only page visits and the events named
// here, which never carry message text, file names, commands, names, room ids or links.

// A PostHog project key is public by design: it can only send events.
const KEY = "phc_nVCUUk3yBXYqwPnZDFCYxu69hrnnoqqyw42UMxXmdFXC";
const HOST = "https://eu.i.posthog.com";
const SITE = "plrl.host";

export type Events = {
  app_opened: { entry: "direct" | "room_link" | "team_invite" | "device_link" } & Campaign;
  sign_in_started: Record<string, never>;
  computer_checked: { found: "absent" | "unlinked" | "ready" };
  computer_linked: { approved: boolean };
  setup_copied: { what: "agent_prompt" | "command" };
  room_started: { resumed: boolean };
  room_joined: { role: string; via: "link" | "team" };
  prompt_sent: { role: string; people: number };
  chat_sent: { role: string; people: number };
  agent_replied: { role: string; people: number };
  guest_prompted: { people: number };
  approval_answered: { decision: string };
  proposal_answered: { decision: string };
  join_answered: { decision: string };
  invite_created: { invited_as: string };
  permission_mode_changed: { mode: string };
  preview_shared: Record<string, never>;
  team_created: Record<string, never>;
  team_joined: Record<string, never>;
  tour_closed: { how: "done" | "skipped" };
};

// Where the landing page says a visit came from. Only short plain tags are kept, so a link cannot smuggle anything else in.
export type Campaign = Partial<Record<"utm_source" | "utm_medium" | "utm_campaign", string>>;

export function campaignOf(location: Pick<Location, "search">): Campaign {
  const query = new URLSearchParams(location.search);
  const campaign: Campaign = {};
  for (const name of ["utm_source", "utm_medium", "utm_campaign"] as const) {
    const value = query.get(name);
    if (value !== null && /^[\w.-]{1,64}$/.test(value)) campaign[name] = value;
  }
  return campaign;
}

// An address can carry a secret in its query or fragment: a room link, a team invite, a device code.
function withoutSecrets(value: unknown): unknown {
  if (typeof value === "string") return /^(https?|wss?):\/\//i.test(value) ? value.replace(/[?#].*$/, "") : value;
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, withoutSecrets(item)]));
  }
  return value;
}

export function scrub(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  return {
    ...event,
    properties: withoutSecrets(event.properties) as CaptureResult["properties"],
    $set: withoutSecrets(event.$set) as CaptureResult["$set"],
    $set_once: withoutSecrets(event.$set_once) as CaptureResult["$set_once"],
  };
}

// Checked here: in cookieless mode the SDK sends events whatever its own respect_dnt option says.
function asksNotToBeTracked(): boolean {
  const { doNotTrack, globalPrivacyControl } = navigator as Navigator & { globalPrivacyControl?: boolean };
  return doNotTrack === "1" || globalPrivacyControl === true;
}

let started = false;

export function startAnalytics(): void {
  if (window.location.hostname !== SITE || asksNotToBeTracked()) return;
  posthog.init(KEY, {
    api_host: HOST,
    defaults: "2026-05-30",
    cookieless_mode: "always",
    before_send: scrub,
    // The client changes the address only to drop what it has read from it, so one visit is one page view.
    capture_pageview: true,
    // Everything that would otherwise be switched on from the project settings stays off here, in code.
    autocapture: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
  });
  started = true;
}

export function track<Name extends keyof Events>(name: Name, ...[properties]: Events[Name] extends Record<string, never> ? [] : [Events[Name]]): void {
  if (started) posthog.capture(name, properties);
}

// What a command the host accepted says about how the room is used. Only its kind and fixed choices are read.
export function trackCommand(command: Command, role: string, people: number): void {
  switch (command.type) {
    case "prompt.submit":
      return track("prompt_sent", { role, people });
    case "chat.send":
      return track("chat_sent", { role, people });
    case "approval.respond":
      return track("approval_answered", { decision: command.decision });
    case "proposal.decide":
      return track("proposal_answered", { decision: command.decision });
    case "join.decide":
      return track("join_answered", { decision: command.decision });
    case "invite.create":
      return track("invite_created", { invited_as: command.role ?? "participant" });
    case "session.set_permission_mode":
      return track("permission_mode_changed", { mode: command.mode });
    case "preview.set":
      return command.port == null ? undefined : track("preview_shared");
  }
}

// What the room's own events say about it being used, each at most once per room per page load. Only the kind of
// an event, the end of a run and the author's role are read; the room is a key in this page's memory and is never sent.
interface Room {
  runs: Set<string>;
  replied: boolean;
  guestPrompted: boolean;
}

const rooms = new Map<string, Room>();

export function trackRoomEvent(room: string, event: Event, role: string, people: number): void {
  let seen = rooms.get(room);
  if (seen === undefined) {
    seen = { runs: new Set(), replied: false, guestPrompted: false };
    rooms.set(room, seen);
  }
  switch (event.type) {
    case "prompt.accepted":
      // The host's own rule for a guest's prompt: a participant wrote it, or the host approved their proposal.
      if (!seen.guestPrompted && (event.provenance.origin === "proposal" || event.provenance.initiator_role !== "host")) {
        seen.guestPrompted = true;
        track("guest_prompted", { people });
      }
      return;
    case "run.started":
      // A run starts for a prompt; one already running when the page opened is not counted.
      seen.runs.add(event.run_id);
      return;
    case "run.ended":
      if (!seen.runs.delete(event.run_id) || seen.replied || event.reason !== "stop") return;
      seen.replied = true;
      track("agent_replied", { role, people });
      return;
  }
}
