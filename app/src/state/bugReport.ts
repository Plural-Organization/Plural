// Reporting a problem: the dialog that is open, and what goes with it. The person sees every line before it is sent.
import { useSyncExternalStore } from "react";
import type { Account, Engine } from "~/platform";
import { DETAILS_MAX } from "~/lib/report-schema";
import { pastProblems, type PastProblem } from "./problems";

/** What it is about when it was opened from an error, "" when from a menu; null while closed. */
let about: string | null = null;
const listeners = new Set<() => void>();
const set = (next: string | null) => {
  about = next;
  listeners.forEach((listener) => listener());
};

export const openReport = (problem = ""): void => set(problem);
export const closeReport = (): void => set(null);

export function useReport(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => about,
  );
}

/** An error's words without what may be private in them: links, addresses, keys, session ids and paths. Of a stack the file's name and place stay. */
export function scrub(text: string): string {
  return text
    .replace(/\b[a-z-]+:\/\/[^\s()]*\/([\w.-]+\.[jt]sx?)(?:\?[^\s():]*)?(:\d+:\d+)/gi, "$1$2")
    .replace(/\b[a-z][a-z+.-]*:\/\/[^\s'"`”)]+/gi, "<link>")
    .replace(/[^\s@'"`“<(]+@[^\s@'"`”>)]+\.[a-z]+/gi, "<email>")
    .replace(/\br_[0-9A-Z]{10,}\b/g, "<session>")
    .replace(/\b(?:sk|pk|gh[a-z]|xox[a-z]|key)[-_][\w-]{8,}|\beyJ[\w.-]{10,}|\b[\w-]{32,}\b/g, "<secret>")
    .replace(/(['"`“])(?:~|[a-z]:)?[\\/](?!v1\/)[^'"`”]+/gi, "$1<path>")
    .replace(/(^|[\s(=:])(?:~|[a-z]:)?[\\/](?!v1\/)[^\s'"`”(),;:]+/gi, "$1<path>");
}

const line = ({ at, text, detail }: PastProblem): string => `${at.toISOString().slice(11, 19)} ${scrub(text)}${detail === null ? "" : `\n${scrub(detail)}`}`;

/** What is sent beside the person's own words. */
export function details(from: { about: string; version: string; kind: string; system: string; lang: string; size: string; online: boolean; engine: Engine | null; account: Account | null }, past: readonly PastProblem[] = pastProblems()): string {
  const engine = from.engine === null ? "unknown" : from.engine.problem !== null ? scrub(from.engine.problem).replace(/\.$/, "") : from.engine.installed ? "ok" : "not installed";
  return [
    `Plural ${from.version}, ${from.kind}, ${from.system}`,
    `Language ${from.lang}, window ${from.size}, ${from.online ? "online" : "offline"}`,
    `Engine: ${engine}. Account: ${from.account === null ? "unknown" : from.account.linked ? "signed in" : "signed out"}.`,
    ...(from.about === "" ? [] : [`Reported from: ${scrub(from.about)}`]),
    ...(past.length === 0 ? ["No problems since the app opened."] : ["", "Recent problems (UTC), newest first:", ...[...past].reverse().map(line)]),
  ]
    .join("\n")
    .slice(0, DETAILS_MAX);
}
