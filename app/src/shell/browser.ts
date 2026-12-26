// The browser as the app's shell (ADR 0022): what the desktop app's main process does, done with what a page
// has, and an honest "not here" for what needs a computer's own programs. The engine is reached over the
// loopback port with a ticket from the accounts service.
import { createDaemon, DaemonError, imageType, fetchHubTransport, fetchTransport, type DaemonRequest, type DaemonTransport, type ForwardedReply } from "@plural/client";
import type { PluralDesktop, Shell } from "~/platform";
import { t } from "~/i18n";
import { copyText } from "~/lib/clipboard";
import { handheld } from "~/lib/device";
import { DAEMON_PORT, INSTALL } from "~/lib/install";
import { accountsClient, AccountError, loginErrorMessage, signInUrl, takeLoginError, type AccountInfo, type Machine } from "./accounts";
import { pendingInvite } from "../lib/orgInvite";
import { BrowserAnalytics } from "./browserAnalytics";

const DAEMON_URL = ((import.meta.env.VITE_DAEMON_URL as string | undefined) ?? `http://127.0.0.1:${DAEMON_PORT}`).replace(/\/+$/, "");
// Set when the build is for a Plural that has accounts; without it a call carries no ticket and the engine
// asks the person to sign in.
const ACCOUNTS_URL = ((import.meta.env.VITE_ACCOUNTS_URL as string | undefined) ?? "").replace(/\/+$/, "");
// Off until the accounts service, the relay and the host that serve remote control are out (ADR 0020, rollout).
const REMOTE = ACCOUNTS_URL !== "" && (import.meta.env.VITE_REMOTE as string | undefined) === "true";
const NOT_HERE = "That needs the Plural app on your computer.";
const accounts = accountsClient(ACCOUNTS_URL);
// A phone or tablet has no engine: it is never asked for one.
const HOSTS = !handheld();
let currentAnalytics: BrowserAnalytics | null = null;

function browserAnalytics(): BrowserAnalytics {
  return (currentAnalytics ??= new BrowserAnalytics({ location: window.location, navigator, storage: localStorage, invited: pendingInvite() !== null, account: () => (ACCOUNTS_URL === "" ? Promise.resolve(null) : accounts.me()) }));
}

/** A ticket for one call: the engine accepts each once. A page that is not signed in says so, instead of sending the engine a call it must refuse. */
async function ticketHeaders(): Promise<Record<string, string>> {
  if (ACCOUNTS_URL === "") return {};
  try {
    return { authorization: `Bearer ${await accounts.ticket()}` };
  } catch (error) {
    if (error instanceof AccountError && error.status === 401) throw new DaemonError(401, "signin", t("Sign in to Plural to use this computer."));
    throw new DaemonError(0, "accounts_unreachable", t("Plural accounts cannot be reached right now."));
  }
}

const engineCalls: DaemonTransport = fetchTransport({ base: DAEMON_URL, headers: ticketHeaders });
// Whether a daemon is here needs no ticket, and none is spent on asking.
const engineStatus = createDaemon(fetchTransport({ base: DAEMON_URL }));

// A browser asks the person before a page may reach this computer, so the page tries only for someone who has Plural on
// a computer, or who asked for it here. Whoever came to talk to their team is asked nothing.
let engineAsked = ACCOUNTS_URL === "";
let hasComputer: Promise<boolean> | null = null;
let signedOut = false;

/** The signed-in account; `undefined` when the accounts service could not be asked, which says nothing about the sign-in. */
function askAccount(): Promise<AccountInfo | null | undefined> {
  const asked = accounts.me().catch(() => undefined);
  const before = hasComputer;
  hasComputer = asked.then((me) => {
    if (me === undefined) return before ?? false;
    signedOut = me === null;
    return me?.machines.some((machine) => !machine.revoked) ?? false;
  });
  return asked;
}

async function looksForEngine(): Promise<boolean> {
  if (!HOSTS) return false;
  if (engineAsked) return true;
  if (hasComputer === null) void askAccount();
  return hasComputer!;
}

// While the browser holds the question about this computer, one ask waits for it. Unless the person asked for the
// engine, the page does not: it opens without one, and has it once there is an answer.
const HELD_MS = 1500;
let asking: ReturnType<typeof engineStatus.status> | null = null;
function askEngine(): ReturnType<typeof engineStatus.status> {
  const status = (asking ??= engineStatus.status().finally(() => (asking = null)));
  return engineAsked ? status : Promise.race([status, new Promise<null>((resolve) => setTimeout(() => resolve(null), HELD_MS))]);
}

/** The desktop's main process counts the sessions it sees begin; here the page does. */
function countSession({ method, path, body }: DaemonRequest, status: number): void {
  const began = method === "POST" && status === 201 ? /^\/v1\/(rooms|rooms\/takeover|tasks\/[^/]+\/take|sessions\/[^/]+\/(resume))$/.exec(path) : null;
  if (began === null) return;
  const local = began[1] === "rooms" && (body as { local?: unknown } | undefined)?.local === true;
  browserAnalytics().track("session_started", { share: local ? "local" : "relay", resumed: began[2] !== undefined });
}

/** The daemon call in the shape the main process answers with, so the page treats both alike. */
async function forwarded(request: DaemonRequest): Promise<ForwardedReply> {
  if (!(await looksForEngine())) {
    // Not signed in, the call would get no ticket: it says so, and nothing is asked of this computer.
    if (HOSTS && signedOut) return { status: 401, body: { error: { code: "signin", message: t("Sign in to Plural to use this computer.") } } };
    return { status: 0, body: { error: { code: "unreachable", message: NOT_HERE } } };
  }
  try {
    const reply = await engineCalls.send(request);
    countSession(request, reply.status);
    return reply;
  } catch (error) {
    const code = error instanceof DaemonError ? error.code : "unreachable";
    const message = error instanceof DaemonError && error.code !== "unreachable" ? error.message : "Plural on this computer cannot be reached.";
    return { status: error instanceof DaemonError ? error.status : 0, body: { error: { code, message } } };
  }
}

// The sign-in error the accounts service sent the person back with, held until the account card is on screen to show it.
let pendingLoginError: string | null = null;
const loginListeners = new Set<(event: { error: string }) => void>();

/** Reads and removes `?login_error=` from the address, once per page. */
function readLoginError(): void {
  if (ACCOUNTS_URL === "" || typeof window === "undefined") return;
  const { clean, code } = takeLoginError(window.location.href);
  if (code === null) return;
  window.history.replaceState(null, "", clean);
  pendingLoginError = t(loginErrorMessage(code));
}

const refused = (): Promise<never> => Promise.reject(new Error(NOT_HERE));
const nothing = () => () => undefined;

function download(name: string, data: Uint8Array, open: boolean, type = ""): string {
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type }));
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
  gitRepositories: refused,
  gitStatus: refused,
  gitDiff: refused,
  gitDiscardFile: refused,
  gitDiscardHunk: refused,
  gitStageHunk: refused,
  gitUnstageHunk: refused,
  gitStage: refused,
  gitUnstage: refused,
  gitCommit: refused,
  gitBranches: refused,
  gitSwitch: refused,
  gitCreateBranch: refused,
  gitFetch: refused,
  gitPull: refused,
  gitPush: refused,
  gitUndoCommit: refused,
  gitResolveConflict: refused,
  gitResolveFile: refused,
  gitLog: refused,
  gitCommitDetail: refused,
  gitCommitDiff: refused,
  gitWork: refused,
  gitBetween: refused,
  gitBlame: refused,
  gitStashes: refused,
  gitStash: refused,
  gitApplyStash: refused,
  gitDropStash: refused,
  terminals: async () => [],
  terminalOpen: refused,
  terminalAttach: async () => null,
  terminalDetach: () => undefined,
  terminalWrite: () => undefined,
  terminalResize: () => undefined,
  terminalSeen: () => undefined,
  terminalClose: () => undefined,
  browserRun: refused,
  browserForget: () => undefined,
  onBrowser: nothing,
  onTerminal: nothing,
  // The Clipboard API can be refused (an embedded page, no permission): the copy falls back to a selection.
  copy: async (text) => {
    if (!(await copyText(text))) throw new Error(t("The browser blocked the clipboard"));
  },
  paste: () => navigator.clipboard.readText().then((text) => text.slice(0, 4096), () => ""),
  reveal: async () => NOT_HERE,
  openFile: async () => NOT_HERE,
  editors: async () => [],
  openInEditor: async () => NOT_HERE,
  saveImage: async (name, data) => download(name, data, false),
  // A tab opens the blob on this page's origin: only a raster picture, typed as one, is opened there.
  async openImage(name, data) {
    const type = imageType(data);
    if (type === null) return t("This file is not a picture, so it was not opened. Save it instead.");
    download(name, data, true, type);
    return "";
  },
  onFrameFailed: nothing,
  onMenu: nothing,
  setShortcuts: async () => "on",
  takeOpenedLink: async () => null,
  setTray: () => undefined,
  async openUrl(url) {
    if (/^https:\/\//.test(url)) window.open(url, "_blank", "noopener,noreferrer");
  },
  async engine() {
    const asked = ACCOUNTS_URL === "" ? null : askAccount();
    const looked = await looksForEngine();
    const [status, me] = await Promise.all([looked ? askEngine() : null, asked]);
    const problem = !looked
      ? null
      : status === null
        ? t("Plural on this computer cannot be reached. Run `plural login` on it.")
        : me && !status.linked
          ? t("Plural on this computer is not signed in. Run `plural login` on it, then approve it on the page it opens.")
          : null;
    // With accounts, signed in means this page is, whatever the computer says; without them, the computer's own link is all there is to know.
    const account =
      ACCOUNTS_URL === ""
        ? status === null
          ? null
          : { linked: status.linked, email: null, expiresAt: null }
        : me === undefined
          ? null
          : { linked: me !== null, email: me?.email ?? null, expiresAt: null };
    return { engine: { installed: status !== null, command: "plural daemon", problem }, account };
  },
  installEngine: async () => ({ opened: false, command: INSTALL }),
  updateCheck: async () => ({ supported: false, current: "", latest: null, stage: "none", problem: null }),
  onUpdate: () => () => undefined,
  updateRestart: () => undefined,
  async login() {
    if (ACCOUNTS_URL === "") throw new Error(t("This build has no Plural sign-in."));
    browserAnalytics().track("sign_in_started");
    // Leaves for Google, which sends the person back to this page.
    window.location.assign(signInUrl(ACCOUNTS_URL, takeLoginError(window.location.href).clean));
  },
  loginCancel: async () => undefined,
  async logout() {
    if (ACCOUNTS_URL !== "") await accounts.signOut();
  },
  onLogin(listener) {
    readLoginError();
    loginListeners.add(listener);
    // Delivered once the listener is settled in, so a remount does not lose it.
    setTimeout(() => {
      if (pendingLoginError !== null && loginListeners.has(listener)) {
        const error = pendingLoginError;
        pendingLoginError = null;
        listener({ error });
      }
    }, 0);
    return () => void loginListeners.delete(listener);
  },
  voice: async () => ({ ready: false, via: null }),
  transcribe: async () => ({ ok: false, problem: "setup", message: NOT_HERE }),
  analytics: async () => browserAnalytics().status(),
  setAnalytics: async (on) => browserAnalytics().setConsent(on),
  analyticsHeard: async (answer) => browserAnalytics().setHeardFrom(answer),
  analyticsFirstRun: async () => browserAnalytics().firstRun(),
  track: (name, properties) => void browserAnalytics().track(name, properties),
  sendReport: (report) => browserAnalytics().sendReport(report),
};

export function browserShell(): Shell {
  return {
    ...bridge,
    kind: "browser",
    can: { host: HOSTS, git: false, reveal: false, terminal: false, browser: false, computers: ACCOUNTS_URL !== "", device: ACCOUNTS_URL !== "", remote: REMOTE, hub: ACCOUNTS_URL !== "", imports: false },
    lookForEngine: () => {
      engineAsked = true;
    },
    hubTransport: () => fetchHubTransport({ base: ACCOUNTS_URL }),
    machines: async (): Promise<Machine[]> => ((await accounts.me())?.machines ?? []).filter((machine) => !machine.revoked),
    revokeMachine: (id) => accounts.revokeMachine(id),
    signedIn: async () => {
      const me = ACCOUNTS_URL === "" ? null : await accounts.me();
      return { signedIn: me !== null, email: me?.email ?? null };
    },
    createClaim: () => accounts.createClaim(),
    remoteTicket: () => accounts.ticket("remote"),
    linkRequest: (code) => accounts.linkRequest(code),
    answerLinkRequest: async (code, approve) => {
      await accounts.answerLinkRequest(code, approve);
      browserAnalytics().track("computer_linked", { approved: approve });
    },
  };
}
