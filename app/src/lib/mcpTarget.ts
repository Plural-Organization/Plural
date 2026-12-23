// What a person types under "Add by hand": a URL with its headers, or a command line as a shell
// would take it. Split here with the shell's own quoting, because the host starts the command
// without a shell: `--header 'Authorization: Bearer x'` cut at its spaces reaches the server as
// three broken words, and it stops with nothing but "Connection closed".

import type { Command, McpServerView } from "@plural/client";

export type McpTarget =
  | { ok: true; url: string; headers: Record<string, string> }
  | { ok: true; command: string; args: string[]; env: Record<string, string> }
  | { ok: false; problem: "empty" | "quote" | "header" | "command" };

const ENV = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const HEADER = /^([^:\s]+):\s*(.*)$/s;

/** The words of a command line: quotes group, a backslash keeps the next character. Null when a quote is left open. */
export function shellWords(line: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let at = 0; at < line.length; at++) {
    const char = line[at] as string;
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (char === "\\" && at + 1 < line.length && (quote === null || '"\\$`'.includes(line[at + 1] as string))) {
      word += line[++at];
      started = true;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote !== null) return null;
  if (started) words.push(word);
  return words;
}

/** Whether a key was typed with it: that server is kept for every session here and not in the project, whose files are committed and sent to others. */
export function holdsKeys(target: McpTarget): boolean {
  if (!target.ok) return false;
  return "url" in target ? Object.keys(target.headers).length > 0 : Object.keys(target.env).length > 0 || target.args.includes("--header");
}

/** Turns a server on or off. Turning on names the configuration that was shown, so the host can refuse one that is another by now. */
export function mcpToggle(server: Pick<McpServerView, "name" | "digest">, enabled: boolean): Command {
  return { type: "mcp.toggle", name: server.name, enabled, ...(enabled && server.digest ? { digest: server.digest } : {}) };
}

export function mcpTarget(typed: string): McpTarget {
  const words = shellWords(typed.trim());
  if (words === null) return { ok: false, problem: "quote" };
  const [first, ...rest] = words;
  if (first === undefined) return { ok: false, problem: "empty" };
  if (/^https?:\/\//i.test(first)) {
    const headers: Record<string, string> = {};
    for (let at = 0; at < rest.length; at += 2) {
      const found = rest[at] === "--header" || rest[at] === "-H" ? HEADER.exec(rest[at + 1] ?? "") : null;
      if (!found) return { ok: false, problem: "header" };
      headers[found[1] as string] = found[2] as string;
    }
    return { ok: true, url: first, headers };
  }
  const env: Record<string, string> = {};
  let at = 0;
  for (let found = ENV.exec(words[at] ?? ""); found; found = ENV.exec(words[++at] ?? "")) env[found[1] as string] = found[2] as string;
  const command = words[at];
  if (command === undefined) return { ok: false, problem: "command" };
  return { ok: true, command, args: words.slice(at + 1), env };
}
