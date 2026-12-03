// The browser as the app's shell (ADR 0022): what the desktop app's main process does, done with what a page
// has, and an honest "not here" for what needs a computer's own programs. The engine is reached over the
// loopback port with a ticket from the accounts service, as the web client does.
import { createDaemon, DaemonError, fetchTransport, type DaemonRequest, type DaemonTransport, type ForwardedReply } from "@plural/client";
import type { PluralDesktop, Shell } from "~/platform";

const DAEMON_URL = ((import.meta.env.VITE_DAEMON_URL as string | undefined) ?? "http://127.0.0.1:47831").replace(/\/+$/, "");
// Set when the build is for a Plural that has accounts; without it a call carries no ticket and the engine
// asks the person to sign in.
const ACCOUNTS_URL = ((import.meta.env.VITE_ACCOUNTS_URL as string | undefined) ?? "").replace(/\/+$/, "");
const INSTALL = "curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh";
const NOT_HERE = "That needs the Plural app on your computer.";

/** A ticket for one call: the engine accepts each once. */
async function ticketHeaders(): Promise<Record<string, string>> {
  if (ACCOUNTS_URL === "") return {};
  try {
    const answer = await fetch(`${ACCOUNTS_URL}/tickets`, { method: "POST", credentials: "include" });
    if (!answer.ok) return {};
    const { ticket } = (await answer.json()) as { ticket?: string };
    return ticket ? { authorization: `Bearer ${ticket}` } : {};
  } catch {
    return {};
  }
}

const engineCalls: DaemonTransport = fetchTransport({ base: DAEMON_URL, headers: ticketHeaders });
// Whether a daemon is here needs no ticket, and none is spent on asking.
const engineStatus = createDaemon(fetchTransport({ base: DAEMON_URL }));

/** The daemon call in the shape the main process answers with, so the page treats both alike. */
async function forwarded(request: DaemonRequest): Promise<ForwardedReply> {
  try {
    return await engineCalls.send(request);
  } catch (error) {
    const code = error instanceof DaemonError ? error.code : "unreachable";
    return { status: 0, body: { error: { code, message: "Plural on this computer cannot be reached." } } };
  }
}

const refused = (): Promise<never> => Promise.reject(new Error(NOT_HERE));
const noTeams = async () => ({ ok: false as const, problem: "other" as const, message: NOT_HERE });
const nothing = () => () => undefined;

function download(name: string, data: Uint8Array, open: boolean): string {
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)]));
  const link = document.createElement("a");
  link.href = url;
  if (open) link.target = "_blank";
  else link.download = name;
  link.rel = "noopener";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return name;
}

const bridge: PluralDesktop = {
  daemon: forwarded,
  agentConfigured: () => undefined,
  whoami: async () => ({ name: "", platform: "browser" }),
  // The engine's own dialog on the computer; the page never learns the folder's path.
  async pickFolder() {
    const picked = await createDaemon(engineCalls).pickFolder();
    return picked === null ? null : { folder: picked.folder, name: picked.name, path: picked.name };
  },
  async mcpRegistry(query, cursor) {
    const params = new URLSearchParams({ limit: "30", version: "latest" });
    if (query.trim()) params.set("search", query.trim());
    if (cursor) params.set("cursor", cursor);
    const response = await fetch(`https://registry.modelcontextprotocol.io/v0.1/servers?${params}`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`the MCP registry answered ${response.status}`);
    return response.json();
  },
  gitStatus: refused,
  gitDiff: refused,
  gitDiscardFile: refused,
  gitDiscardHunk: refused,
  gitStage: refused,
  gitUnstage: refused,
  gitCommit: refused,
  copy: (text) => navigator.clipboard.writeText(text),
  paste: () => navigator.clipboard.readText().then((text) => text.slice(0, 4096), () => ""),
  reveal: async () => NOT_HERE,
  saveImage: async (name, data) => download(name, data, false),
  openImage: async (name, data) => download(name, data, true),
  onMenu: nothing,
  setTray: () => undefined,
  async openUrl(url) {
    if (/^https:\/\//.test(url)) window.open(url, "_blank", "noopener,noreferrer");
  },
  async engine() {
    const status = await engineStatus.status();
    return {
      engine: { installed: status !== null, command: "plural daemon", problem: status === null ? "Plural on this computer cannot be reached. Run `plural login` on it." : null },
      account: { linked: status?.linked ?? false, email: null, expiresAt: null },
    };
  },
  teams: async () => [],
  useTeam: async () => ({ ok: false, message: NOT_HERE }),
  teamCreate: noTeams,
  teamJoin: noTeams,
  teamInvite: noTeams,
  teamMembers: noTeams,
  teamLeave: noTeams,
  installEngine: async () => ({ opened: false, command: INSTALL }),
  login: refused,
  loginCancel: async () => undefined,
  logout: async () => undefined,
  onLogin: nothing,
  voice: async () => ({ ready: false, via: null }),
  transcribe: async () => ({ ok: false, problem: "setup", message: NOT_HERE }),
  analytics: async () => null,
  setAnalytics: async () => null,
  analyticsHeard: async () => undefined,
  analyticsFirstRun: async () => undefined,
  track: () => undefined,
};

export function browserShell(): Shell {
  return { ...bridge, kind: "browser", can: { git: false, teams: false, reveal: false } };
}
