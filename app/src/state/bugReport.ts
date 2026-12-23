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

/** What the person has written and not sent: closing the window by a stray key does not lose it. */
export const unsent = { text: "" };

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

const PATH = /(^|[\s(=:])(?:~|[a-z]:)?[\\/](?!v1\/)(?:[^\s'"`”(),;:]| (?=[^'"`”(),;:\n]{0,200}[\\/]))+/gi;
// Of two parts at least, the last one a file's name or the first a known kind of folder: "and/or" is no path.
const RELATIVE = /(^|[\s'"`“(=:])(?:\.{1,2}[\\/])?(?:[\p{L}\p{N}@._+-]{1,100}[\\/]){1,20}[\p{L}\p{N}@_+-][\p{L}\p{N}@._+-]{0,100}\.[a-z][a-z0-9]{0,9}(?![\p{L}\p{N}./\\])/giu;

/** An error's words without what may be private in them: links, addresses, keys, session ids and paths. Of a stack the file's name and place stay. */
export function scrub(text: string): string {
  return text
    .replace(/\b[a-z-]+:\/\/[^\s()]*\/([\w.-]+\.[jt]sx?)(?:\?[^\s():]*)?(:\d+:\d+)/gi, "$1$2")
    .replace(/\b[a-z][a-z+.-]*:\/\/[^\s'"`”)]+/gi, "<link>")
    .replace(/[^\s@'"`“<(]{1,100}@[^\s@'"`”>):]+\.[a-z]+(?::[^\s'"`”)]+)?/gi, "<email>")
    .replace(/\br_[0-9A-Z]{10,}\b/gi, "<session>")
    .replace(/\bBearer\s+[^\s'"`”]+/gi, "Bearer <secret>")
    .replace(/\b([\w-]{0,60}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key)[\w-]{0,60}\s?[=:]\s?)(["']?)[^\s'",;]+/gi, "$1$2<secret>")
    .replace(/\b(?:(?:sk|pk|gh[a-z]|xox[a-z]|key)[-_][\w-]{8,}|github_pat_\w+|(?:AKIA|ASIA)[0-9A-Z]{12,}|eyJ[\w.-]{10,}|[\w-]{32,})\b/g, "<secret>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<host>")
    .replace(/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|host(?:name)?)(\s+)(?!<)([\w-]+(?:\.[\w-]+)+)(?::\d+)?/gi, "$1$2<host>")
    .replace(/(['"`“])(?:~|[a-z]:)?[\\/](?!v1\/)[^'"`”]+/gi, "$1<path>")
    .replace(PATH, "$1<path>")
    .replace(RELATIVE, "$1<path>");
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
