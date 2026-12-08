// Where one has been in the app, for the back and forward arrows. A place is what the main area shows,
// under which organization. A phone has its own way back (device.ts) and no arrows.
import { useEffect, useRef, useState } from "react";
import type { Section } from "~/components/setup/Settings";

export type Place = { org: string | null } & (
  | { kind: "home" }
  | { kind: "session"; room: string }
  | { kind: "chat"; channel: string; topic: string | null }
  | { kind: "mission" }
  | { kind: "settings"; section: Section }
);

/** What is on screen: settings cover mission control, which covers a chat, which covers a session. */
export function placeOf({ org, settings, mission, chat, session }: { org: string | null; settings: Section | null; mission: boolean; chat: { channel: string; topic: string | null } | null; session: string | null }): Place {
  if (settings !== null) return { org, kind: "settings", section: settings };
  if (mission) return { org, kind: "mission" };
  if (chat !== null) return { org, kind: "chat", channel: chat.channel, topic: chat.topic };
  return session === null ? { org, kind: "home" } : { org, kind: "session", room: session };
}

export interface Trail {
  places: Place[];
  at: number;
}

export const NOWHERE: Trail = { places: [], at: -1 };
const KEPT = 50;
const same = (a: Place | undefined, b: Place) => JSON.stringify(a) === JSON.stringify(b);

/** Going somewhere new drops what was ahead. */
export function visit(trail: Trail, place: Place): Trail {
  if (same(trail.places[trail.at], place)) return trail;
  const places = [...trail.places.slice(0, trail.at + 1), place].slice(-KEPT);
  return { places, at: places.length - 1 };
}

/** The trail one step back or forward, past what can no longer be shown; null when there is nowhere to go. */
export function move(trail: Trail, by: 1 | -1, reachable: (place: Place) => boolean): Trail | null {
  const here = trail.places[trail.at];
  for (let at = trail.at + by; at >= 0 && at < trail.places.length; at += by) {
    const place = trail.places[at]!;
    if (!same(here, place) && reachable(place)) return { ...trail, at };
  }
  return null;
}

/** ⌘[ and ⌘] (Ctrl elsewhere): by the character typed, or by the key's place in a layout that types another there. */
export function arrowKey(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): 1 | -1 | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null;
  if (event.key === "[") return -1;
  if (event.key === "]") return 1;
  return event.code === "BracketLeft" ? -1 : event.code === "BracketRight" ? 1 : null;
}

/** `place` is null while the screen is on its way somewhere, so the way there is not recorded. */
export function useViewHistory(place: Place | null, reachable: (place: Place) => boolean, show: (place: Place) => void) {
  const [trail, setTrail] = useState(NOWHERE);
  useEffect(() => {
    if (place !== null) setTrail((current) => visit(current, place));
  }, [JSON.stringify(place)]);
  const behind = move(trail, -1, reachable);
  const ahead = move(trail, 1, reachable);
  const go = (to: Trail | null) => {
    if (to === null) return;
    setTrail(to);
    show(to.places[to.at]!);
  };
  const back = () => go(behind);
  const forward = () => go(ahead);
  const keys = useRef({ back, forward });
  keys.current = { back, forward };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // An editor that uses these keys has already taken them.
      const by = event.defaultPrevented ? null : arrowKey(event);
      if (by === null) return;
      event.preventDefault();
      if (by === -1) keys.current.back();
      else keys.current.forward();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return { back, forward, canBack: behind !== null, canForward: ahead !== null };
}
