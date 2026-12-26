import { contextBridge, ipcRenderer } from "electron";

// The only doors from the page to this computer: pick a folder, start or stop a hosted session,
// list the saved ones, and the clipboard.
contextBridge.exposeInMainWorld("plural", {
  daemon: (request: unknown) => ipcRenderer.invoke("plural:daemon", request),
  agentConfigured: (provider: string, model: string | null) => ipcRenderer.send("plural:agent-configured", provider, model),
  whoami: () => ipcRenderer.invoke("plural:whoami"),
  takeOpenedLink: () => ipcRenderer.invoke("plural:opened-link"),
  microphone: () => ipcRenderer.invoke("plural:microphone"),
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
  gitPush: (room: string, repo: string) => ipcRenderer.invoke("plural:git-push", room, repo),
  gitUndoCommit: (room: string, repo: string, sha: string) => ipcRenderer.invoke("plural:git-undo-commit", room, repo, sha),
  gitResolveConflict: (room: string, repo: string, path: string, index: number, text: string, take: "ours" | "theirs" | "both") => ipcRenderer.invoke("plural:git-resolve-conflict", room, repo, path, index, text, take),
  gitResolveFile: (room: string, repo: string, path: string, take: "ours" | "theirs") => ipcRenderer.invoke("plural:git-resolve-file", room, repo, path, take),
  gitLog: (room: string, repo: string, path: string | null, skip: number) => ipcRenderer.invoke("plural:git-log", room, repo, path, skip),
  gitCommitDetail: (room: string, repo: string, sha: string) => ipcRenderer.invoke("plural:git-commit-detail", room, repo, sha),
  gitCommitDiff: (room: string, repo: string, sha: string, path: string, from: string | null) => ipcRenderer.invoke("plural:git-commit-diff", room, repo, sha, path, from),
  gitWork: (room: string, repo: string, base: string | null) => ipcRenderer.invoke("plural:git-work", room, repo, base),
  gitBetween: (base: string, head: string) => ipcRenderer.invoke("plural:git-between", base, head),
  gitBlame: (room: string, repo: string, path: string, before: string | null) => ipcRenderer.invoke("plural:git-blame", room, repo, path, before),
  gitStashes: (room: string, repo: string) => ipcRenderer.invoke("plural:git-stashes", room, repo),
  gitStash: (room: string, repo: string, message: string) => ipcRenderer.invoke("plural:git-stash", room, repo, message),
  gitApplyStash: (room: string, repo: string, sha: string, drop: boolean) => ipcRenderer.invoke("plural:git-apply-stash", room, repo, sha, drop),
  gitDropStash: (room: string, repo: string, sha: string) => ipcRenderer.invoke("plural:git-drop-stash", room, repo, sha),
  terminals: (room: string) => ipcRenderer.invoke("plural:terminal-list", room),
  terminalOpen: (room: string, cols: number, rows: number) => ipcRenderer.invoke("plural:terminal-open", room, cols, rows),
  terminalAttach: (id: string) => ipcRenderer.invoke("plural:terminal-attach", id),
  terminalWrite: (id: string, data: string) => ipcRenderer.send("plural:terminal-write", id, data),
  terminalResize: (id: string, cols: number, rows: number) => ipcRenderer.send("plural:terminal-resize", id, cols, rows),
  terminalSeen: (id: string, count: number) => ipcRenderer.send("plural:terminal-seen", id, count),
  terminalClose: (id: string) => ipcRenderer.send("plural:terminal-close", id),
  terminalDetach: (id: string) => ipcRenderer.send("plural:terminal-detach", id),
  onTerminal: (listener: (event: unknown) => void) => {
    const handler = (_event: unknown, event: unknown) => listener(event);
    ipcRenderer.on("plural:terminal", handler);
    return () => ipcRenderer.removeListener("plural:terminal", handler);
  },
  browserRun: (room: string, contents: number, step: unknown) => ipcRenderer.invoke("plural:browser-run", room, contents, step),
  browserForget: (room: string) => ipcRenderer.send("plural:browser-forget", room),
  onBrowser: (listener: (event: unknown) => void) => {
    const handler = (_event: unknown, event: unknown) => listener(event);
    ipcRenderer.on("plural:browser", handler);
    return () => ipcRenderer.removeListener("plural:browser", handler);
  },
  copy: (text: string) => ipcRenderer.invoke("plural:copy", text),
  paste: () => ipcRenderer.invoke("plural:paste"),
  reveal: (room: string) => ipcRenderer.invoke("plural:reveal", room),
  openFile: (room: string, path: string) => ipcRenderer.invoke("plural:open-file", room, path),
  editors: () => ipcRenderer.invoke("plural:editors"),
  openInEditor: (id: string, room: string, file: string | null, line: number | null) => ipcRenderer.invoke("plural:open-in-editor", id, room, file, line),
  openUrl: (url: string) => ipcRenderer.invoke("plural:open-url", url),
  engine: () => ipcRenderer.invoke("plural:engine"),
  installEngine: () => ipcRenderer.invoke("plural:install-engine"),
  updateCheck: () => ipcRenderer.invoke("plural:update-check"),
  updateRestart: () => ipcRenderer.send("plural:update-restart"),
  onUpdate: (listener: (status: unknown) => void) => {
    const handler = (_event: unknown, status: unknown) => listener(status);
    ipcRenderer.on("plural:update", handler);
    return () => ipcRenderer.removeListener("plural:update", handler);
  },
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
  setShortcuts: (keys: unknown, recording: boolean) => ipcRenderer.invoke("plural:shortcuts", keys, recording),
  setTray: (payload: unknown) => ipcRenderer.send("plural:tray", payload),
  analytics: () => ipcRenderer.invoke("plural:analytics"),
  setAnalytics: (on: boolean) => ipcRenderer.invoke("plural:analytics-consent", on),
  analyticsHeard: (answer: string | null) => ipcRenderer.invoke("plural:analytics-heard", answer),
  analyticsFirstRun: () => ipcRenderer.invoke("plural:analytics-first-run"),
  // Checked in the main process against the events it knows; anything else is dropped there.
  track: (name: string, properties?: Record<string, string | number | boolean>) => ipcRenderer.send("plural:track", name, properties ?? {}),
  sendReport: (report: unknown) => ipcRenderer.invoke("plural:report", report),
  onFrameFailed: (listener: (url: string, code: number) => void) => {
    const handler = (_event: unknown, url: string, code: number) => listener(url, code);
    ipcRenderer.on("plural:frame-failed", handler);
    return () => ipcRenderer.removeListener("plural:frame-failed", handler);
  },
  onMenu: (listener: (action: string, detail?: unknown) => void) => {
    const handler = (_event: unknown, action: string, detail?: unknown) => listener(action, detail);
    ipcRenderer.on("plural:menu", handler);
    return () => ipcRenderer.removeListener("plural:menu", handler);
  },
});
