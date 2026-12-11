import { contextBridge, ipcRenderer } from "electron";

// The only doors from the page to this computer: pick a folder, start or stop a hosted session,
// list the saved ones, and the clipboard.
contextBridge.exposeInMainWorld("plural", {
  daemon: (request: unknown) => ipcRenderer.invoke("plural:daemon", request),
  agentConfigured: (provider: string, model: string | null) => ipcRenderer.send("plural:agent-configured", provider, model),
  whoami: () => ipcRenderer.invoke("plural:whoami"),
  pickFolder: () => ipcRenderer.invoke("plural:pick-folder"),
  mcpRegistry: (query: string, cursor: string | null) => ipcRenderer.invoke("plural:mcp-registry", query, cursor),
  gitRepositories: (room: string) => ipcRenderer.invoke("plural:git-repositories", room),
  gitStatus: (room: string, repo: string) => ipcRenderer.invoke("plural:git-status", room, repo),
  gitDiff: (room: string, repo: string, path: string, from: string | null) => ipcRenderer.invoke("plural:git-diff", room, repo, path, from),
  gitDiscardFile: (room: string, repo: string, path: string) => ipcRenderer.invoke("plural:git-discard-file", room, repo, path),
  gitDiscardHunk: (room: string, repo: string, path: string, hunk: string) => ipcRenderer.invoke("plural:git-discard-hunk", room, repo, path, hunk),
  gitStageHunk: (room: string, repo: string, path: string, hunk: string) => ipcRenderer.invoke("plural:git-stage-hunk", room, repo, path, hunk),
  gitUnstageHunk: (room: string, repo: string, path: string, hunk: string) => ipcRenderer.invoke("plural:git-unstage-hunk", room, repo, path, hunk),
  gitStage: (room: string, repo: string, paths: string[]) => ipcRenderer.invoke("plural:git-stage", room, repo, paths),
  gitUnstage: (room: string, repo: string, paths: string[]) => ipcRenderer.invoke("plural:git-unstage", room, repo, paths),
  gitCommit: (room: string, repo: string, message: string, all: boolean) => ipcRenderer.invoke("plural:git-commit", room, repo, message, all),
  gitBranches: (room: string, repo: string) => ipcRenderer.invoke("plural:git-branches", room, repo),
  gitSwitch: (room: string, repo: string, ref: string) => ipcRenderer.invoke("plural:git-switch", room, repo, ref),
  gitCreateBranch: (room: string, repo: string, name: string) => ipcRenderer.invoke("plural:git-create-branch", room, repo, name),
  gitFetch: (room: string, repo: string) => ipcRenderer.invoke("plural:git-fetch", room, repo),
  gitPull: (room: string, repo: string) => ipcRenderer.invoke("plural:git-pull", room, repo),
  copy: (text: string) => ipcRenderer.invoke("plural:copy", text),
  paste: () => ipcRenderer.invoke("plural:paste"),
  reveal: (folder: string) => ipcRenderer.invoke("plural:reveal", folder),
  openUrl: (url: string) => ipcRenderer.invoke("plural:open-url", url),
  engine: () => ipcRenderer.invoke("plural:engine"),
  installEngine: () => ipcRenderer.invoke("plural:install-engine"),
  updateCheck: () => ipcRenderer.invoke("plural:update-check"),
  updateInstall: () => ipcRenderer.invoke("plural:update-install"),
  login: () => ipcRenderer.invoke("plural:login"),
  loginCancel: () => ipcRenderer.invoke("plural:login-cancel"),
  logout: () => ipcRenderer.invoke("plural:logout"),
  onLogin: (listener: (event: unknown) => void) => {
    const handler = (_event: unknown, event: unknown) => listener(event);
    ipcRenderer.on("plural:login-event", handler);
    return () => ipcRenderer.removeListener("plural:login-event", handler);
  },
  voice: () => ipcRenderer.invoke("plural:voice"),
  transcribe: (audio: Uint8Array, lang: string) => ipcRenderer.invoke("plural:transcribe", audio, lang),
  saveImage: (name: string, data: Uint8Array) => ipcRenderer.invoke("plural:image-save", name, data),
  openImage: (name: string, data: Uint8Array) => ipcRenderer.invoke("plural:image-open", name, data),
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
