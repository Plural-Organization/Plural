import { contextBridge, ipcRenderer } from "electron";

// The only doors from the page to this computer: pick a folder, start or stop a hosted session,
// list the saved ones, and the clipboard.
contextBridge.exposeInMainWorld("plural", {
  daemon: (request: unknown) => ipcRenderer.invoke("plural:daemon", request),
  whoami: () => ipcRenderer.invoke("plural:whoami"),
  pickFolder: () => ipcRenderer.invoke("plural:pick-folder"),
  sessions: () => ipcRenderer.invoke("plural:sessions"),
  hosted: () => ipcRenderer.invoke("plural:hosted"),
  start: (folder: string, resume: string | null, share: "relay" | "local" | "tunnel" | null = null, tunnel: string | null = null) => ipcRenderer.invoke("plural:start", folder, resume, share, tunnel),
  onTunnel: (listener: (status: unknown) => void) => {
    const handler = (_event: unknown, status: unknown) => listener(status);
    ipcRenderer.on("plural:tunnel", handler);
    return () => ipcRenderer.removeListener("plural:tunnel", handler);
  },
  stop: (room: string) => ipcRenderer.invoke("plural:stop", room),
  configure: (room: string, preset: string, model: string | null) => ipcRenderer.invoke("plural:configure", room, preset, model),
  mcpRegistry: (query: string, cursor: string | null) => ipcRenderer.invoke("plural:mcp-registry", query, cursor),
  touch: (room: string) => ipcRenderer.invoke("plural:touch", room),
  deleteSession: (room: string) => ipcRenderer.invoke("plural:delete", room),
  gitStatus: (room: string) => ipcRenderer.invoke("plural:git-status", room),
  gitDiff: (room: string, path: string) => ipcRenderer.invoke("plural:git-diff", room, path),
  gitDiscardFile: (room: string, path: string) => ipcRenderer.invoke("plural:git-discard-file", room, path),
  gitDiscardHunk: (room: string, path: string, hunk: string) => ipcRenderer.invoke("plural:git-discard-hunk", room, path, hunk),
  gitStage: (room: string, paths: string[]) => ipcRenderer.invoke("plural:git-stage", room, paths),
  gitUnstage: (room: string, paths: string[]) => ipcRenderer.invoke("plural:git-unstage", room, paths),
  gitCommit: (room: string, message: string, all: boolean) => ipcRenderer.invoke("plural:git-commit", room, message, all),
  copy: (text: string) => ipcRenderer.invoke("plural:copy", text),
  paste: () => ipcRenderer.invoke("plural:paste"),
  reveal: (folder: string) => ipcRenderer.invoke("plural:reveal", folder),
  openUrl: (url: string) => ipcRenderer.invoke("plural:open-url", url),
  engine: () => ipcRenderer.invoke("plural:engine"),
  teams: () => ipcRenderer.invoke("plural:teams"),
  useTeam: (id: string) => ipcRenderer.invoke("plural:team-use", id),
  teamCreate: (name: string, member: string) => ipcRenderer.invoke("plural:team-create", name, member),
  teamJoin: (code: string, member: string, relay: string | null) => ipcRenderer.invoke("plural:team-join", code, member, relay),
  teamInvite: () => ipcRenderer.invoke("plural:team-invite"),
  teamMembers: () => ipcRenderer.invoke("plural:team-members"),
  teamLeave: () => ipcRenderer.invoke("plural:team-leave"),
  tunnelTools: () => ipcRenderer.invoke("plural:tunnel-tools"),
  hostedTeam: () => ipcRenderer.invoke("plural:team-hosted"),
  hostTeam: (name: string, member: string, kind: string) => ipcRenderer.invoke("plural:team-host", name, member, kind),
  stopHostingTeam: () => ipcRenderer.invoke("plural:team-host-stop"),
  onTeamHost: (listener: (event: { step?: string; changed?: boolean }) => void) => {
    const step = (_event: unknown, text: string) => listener({ step: text });
    const changed = () => listener({ changed: true });
    ipcRenderer.on("plural:team-host-step", step);
    ipcRenderer.on("plural:team-hosted-changed", changed);
    return () => {
      ipcRenderer.removeListener("plural:team-host-step", step);
      ipcRenderer.removeListener("plural:team-hosted-changed", changed);
    };
  },
  installEngine: () => ipcRenderer.invoke("plural:install-engine"),
  login: () => ipcRenderer.invoke("plural:login"),
  loginCancel: () => ipcRenderer.invoke("plural:login-cancel"),
  logout: () => ipcRenderer.invoke("plural:logout"),
  onLogin: (listener: (event: unknown) => void) => {
    const handler = (_event: unknown, event: unknown) => listener(event);
    ipcRenderer.on("plural:login-event", handler);
    return () => ipcRenderer.removeListener("plural:login-event", handler);
  },
  catalog: () => ipcRenderer.invoke("plural:catalog"),
  agentKey: (provider: string, key: string) => ipcRenderer.invoke("plural:agent-key", provider, key),
  agentForgetKey: (provider: string) => ipcRenderer.invoke("plural:agent-forget-key", provider),
  agentUse: (provider: string, model: string | null) => ipcRenderer.invoke("plural:agent-use", provider, model),
  agentTest: (provider: string, model: string | null) => ipcRenderer.invoke("plural:agent-test", provider, model),
  agentInstall: (part: string) => ipcRenderer.invoke("plural:agent-install", part),
  agentSignIn: (tool: string) => ipcRenderer.invoke("plural:agent-sign-in", tool),
  voice: () => ipcRenderer.invoke("plural:voice"),
  transcribe: (audio: Uint8Array, lang: string) => ipcRenderer.invoke("plural:transcribe", audio, lang),
  saveImage: (name: string, data: Uint8Array) => ipcRenderer.invoke("plural:image-save", name, data),
  openImage: (name: string, data: Uint8Array) => ipcRenderer.invoke("plural:image-open", name, data),
  telegram: () => ipcRenderer.invoke("plural:telegram"),
  telegramConnect: (token: string | null) => ipcRenderer.invoke("plural:telegram-connect", token),
  telegramDisconnect: () => ipcRenderer.invoke("plural:telegram-disconnect"),
  telegramForget: () => ipcRenderer.invoke("plural:telegram-forget"),
  onTelegram: (listener: (status: unknown) => void) => {
    const handler = (_event: unknown, status: unknown) => listener(status);
    ipcRenderer.on("plural:telegram-status", handler);
    return () => ipcRenderer.removeListener("plural:telegram-status", handler);
  },
  setTray: (payload: unknown) => ipcRenderer.send("plural:tray", payload),
  analytics: () => ipcRenderer.invoke("plural:analytics"),
  setAnalytics: (on: boolean) => ipcRenderer.invoke("plural:analytics-consent", on),
  analyticsHeard: (answer: string | null) => ipcRenderer.invoke("plural:analytics-heard", answer),
  analyticsFirstRun: () => ipcRenderer.invoke("plural:analytics-first-run"),
  // Checked in the main process against the events it knows; anything else is dropped there.
  track: (name: string, properties?: Record<string, string | number | boolean>) => ipcRenderer.send("plural:track", name, properties ?? {}),
  onMenu: (listener: (action: string, detail?: unknown) => void) => {
    const handler = (_event: unknown, action: string, detail?: unknown) => listener(action, detail);
    ipcRenderer.on("plural:menu", handler);
    return () => ipcRenderer.removeListener("plural:menu", handler);
  },
});
