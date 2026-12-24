// The way from a session to the parts of the app outside it, for what its agent was asked to open (ADR 0064).
import { createContext } from "react";
import type { OutsidePlace } from "~/lib/appPlace";

/** Null where the app around the session has no such places. */
export const OpenPlace = createContext<((place: OutsidePlace, target: string | null, organization: string | null) => void) | null>(null);
