// The Plural desktop app: one window over the sessions this computer hosts. The window layout
// and titlebar follow T3 Code (https://github.com/pingdotgg/t3code, MIT License).
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeTheme, shell } from "electron";
import { existsSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, isAbsolute } from "node:path";
import { Hosts, type Share } from "./hosts";
import { tunnelTools } from "./tunnels";
import { forward } from "@plural/engine/daemon-forward";
import { isTunnelKind } from "@plural/engine/tunnel";
import { agent, catalog, engine, Login, logout, run, teamCreate, teamInvite, teamJoin, teamLeave, teamMembers, teams, useTeam } from "./services";
import { hostedTeam, hostTeam, stopHosting } from "./team-hosting";
import { TelegramBridge } from "./telegram";
import { PluralTray, type TrayAction, type TrayPayload } from "./tray";
import { transcribe, voiceStatus } from "./voice";
import { execFile } from "node:child_process";
import * as git from "./git";
import { Analytics, analyticsAllowed } from "./analytics";
import { FROM_PAGE, isEventName, modelFamily, providerKey } from "./analytics-schema";

const DEV_URL = process.env["PLURAL_GUI_DEV_URL"];
// Whether a page is the app's own: its built page from disk, or the dev server.
const own = (url: string): boolean => (DEV_URL ? url.startsWith(DEV_URL) : url.startsWith("file://"));

// Opened from the Dock, the app gets launchd's short PATH; the installer puts plural-host here.
const extra = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
process.env["PATH"] = [...(process.env["PATH"] ?? "").split(":").filter(Boolean), ...extra.filter((dir) => !(process.env["PATH"] ?? "").includes(dir))].join(":");
// While developing in the Plural repository (this app is its desktop/ folder, or PLURAL_REPO
// names another checkout), the app uses that checkout's engine, which has the newest protocol;
// installed, it uses plural-host from PATH.
const repoHost = join(process.env["PLURAL_REPO"] ?? join(__dirname, "..", ".."), ".venv", "bin", "plural-host");
if (!process.env["PLURAL_HOST_CMD"] && existsSync(repoHost)) process.env["PLURAL_HOST_CMD"] = repoHost;
// A tunnel's state reaches every window, so the Invite menu can say when it opens or closes.
const hosts = new Hosts((status) => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("plural:tunnel", status);
});
let main: BrowserWindow | null = null;
let telegram: TelegramBridge | null = null;
let tray: PluralTray | null = null;
let analytics: Analytics | null = null;
// The quick prompt's global shortcut; PLURAL_QUICK_SHORTCUT picks another, "off" turns it off.
const QUICK = process.env["PLURAL_QUICK_SHORTCUT"] === "off" ? null : process.env["PLURAL_QUICK_SHORTCUT"] || "Alt+Space";

/** Brings the window to the front, making it again when it was closed. */
function showMain(): BrowserWindow {
  if (main === null || main.isDestroyed()) main = createWindow();
  if (main.isMinimized()) main.restore();
  main.show();
  if (process.platform === "darwin") app.focus({ steal: true });
  main.focus();
  return main;
}

/** Tells the page about a menu action once it is there to hear it. */
function toPage(action: string, detail?: unknown): void {
  const window = showMain();
  const send = () => window.webContents.send("plural:menu", action, detail);
  if (window.webContents.isLoading()) window.webContents.once("did-finish-load", send);
  else send();
}

app.setName("Plural");
// The relay serves Plural clients only and knows them by their User-Agent; a browser page cannot
// set one, but the app can, for every request its window makes.
app.userAgentFallback = `plural/${app.getVersion()} (desktop)`;

function backgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#000000" : "#fcfcfc";
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    title: "Plural",
    // Development aid: PLURAL_GUI_SIZE=930x600 opens the window at that size.
    width: Number(process.env["PLURAL_GUI_SIZE"]?.split("x")[0]) || 1280,
    height: Number(process.env["PLURAL_GUI_SIZE"]?.split("x")[1]) || 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: backgroundColor(),
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 18 } }
      : { titleBarStyle: "hidden" as const, titleBarOverlay: { height: 52, color: "#00000000", symbolColor: "#888" } }),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (main === window) main = null;
    // The page that watched approvals is gone; the tray must not offer stale ones.
    tray?.update({ items: [], strings: undefined } as unknown as TrayPayload);
  });
  window.webContents.on("render-process-gone", () => tray?.update({ items: [], strings: undefined } as unknown as TrayPayload));
  // Only the app itself may ask for the microphone (voice); a previewed site gets nothing.
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const top = details.requestingUrl ?? "";
    callback(permission === "media" && contents === window.webContents && (details.isMainFrame ?? true) && own(top) && !("mediaTypes" in details && (details.mediaTypes ?? []).includes("video")));
  });
  window.webContents.session.setPermissionCheckHandler((_contents, permission, origin) => permission === "media" && own(origin));
  // A frame (the preview) may only show web pages.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !/^https?:/.test(event.url) && event.url !== "about:blank") event.preventDefault();
  });
  // Development aid: PLURAL_GUI_CAPTURE=<file.png> saves what the window shows a few seconds in.
  const capture = process.env["PLURAL_GUI_CAPTURE"];
  if (capture) {
    window.webContents.once("did-finish-load", () => {
      setTimeout(() => void window.webContents.capturePage().then((image) => writeFileSync(capture, image.toPNG())), Number(process.env["PLURAL_GUI_CAPTURE_MS"] ?? 4000));
    });
  }
  // Links the agent writes open in the browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    }
  });
  if (DEV_URL) {
    void window.loadURL(DEV_URL);
  } else {
    void window.loadFile(join(__dirname, "..", "dist", "index.html"));
  }
  return window;
}

function menu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        { label: "New Session…", accelerator: "CmdOrCtrl+N", click: () => main?.webContents.send("plural:menu", "new-session") },
        { label: "Join a Session…", accelerator: "CmdOrCtrl+J", click: () => main?.webContents.send("plural:menu", "join-session") },
        { type: "separator" },
        { label: "Mission Control", accelerator: "CmdOrCtrl+Shift+M", click: () => main?.webContents.send("plural:menu", "mission") },
        { label: "Quick Prompt…", ...(QUICK ? { accelerator: QUICK, registerAccelerator: false } : {}), click: () => toPage("quick-prompt") },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// What waits for the person, for the menu bar icon.
ipcMain.on("plural:tray", (_event, payload: unknown) => {
  const valid = typeof payload === "object" && payload !== null && Array.isArray((payload as TrayPayload).items) && typeof (payload as TrayPayload).strings === "object";
  if (valid) tray?.update(payload as TrayPayload);
});
ipcMain.handle("plural:whoami", () => ({ name: hosts.name, platform: process.platform }));
ipcMain.handle("plural:pick-folder", async () => {
  const options: Electron.OpenDialogOptions = { title: "Open a project folder", properties: ["openDirectory", "createDirectory"] };
  const picked = main ? await dialog.showOpenDialog(main, options) : await dialog.showOpenDialog(options);
  const folder = picked.canceled ? undefined : picked.filePaths[0];
  return folder === undefined ? null : { folder, name: basename(folder) };
});
// The page's calls to the engine's daemon, sent over its socket (ADR 0022). Only the app's own page may ask, and
// only for what `daemon-routes` lists; the main process adds nothing the page chose, no header, no address.
ipcMain.handle("plural:daemon", (event, request: unknown) =>
  main !== null && event.senderFrame === main.webContents.mainFrame && own(event.senderFrame?.url ?? "")
    ? forward(request)
    : { status: 0, body: { error: { code: "not_allowed", message: "Only the app's own page may ask the engine." } } },
);
ipcMain.handle("plural:sessions", () => hosts.sessions());
ipcMain.handle("plural:hosted", () => hosts.list());
ipcMain.handle("plural:start", async (_event, folder: string, resume: string | null, share: Share | null, tunnel: unknown) => {
  const mode = share === "relay" || share === "local" || share === "tunnel" ? share : null;
  const running = resume !== null && hosts.list().some((item) => item.room === resume);
  const entry = await hosts.start(folder, resume, mode, isTunnelKind(tunnel) ? tunnel : null);
  // Opening a session that already runs here starts nothing; a restart to share it differently does.
  if (!running || mode !== null) analytics?.track("session_started", { share: entry.share, resumed: resume !== null });
  return entry;
});
ipcMain.handle("plural:stop", (_event, room: string) => hosts.stop(room));
ipcMain.handle("plural:configure", (_event, room: string, preset: string, model: string | null) => hosts.configure(room, preset, model));
// The official MCP registry, read here so the page needs no cross-origin access.
ipcMain.handle("plural:mcp-registry", async (_event, query: string, cursor: string | null) => {
  const params = new URLSearchParams({ limit: "30", version: "latest" });
  if (query.trim()) params.set("search", query.trim());
  if (cursor) params.set("cursor", cursor);
  const response = await fetch(`https://registry.modelcontextprotocol.io/v0.1/servers?${params}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`the MCP registry answered ${response.status}`);
  return response.json();
});
ipcMain.handle("plural:touch", (_event, room: string) => hosts.touch(room));
// Ends the session for everyone in it, then removes its history from this computer.
ipcMain.handle("plural:delete", async (_event, room: string) => {
  if (!/^r_[0-9A-Z]{26}$/.test(room)) throw new Error("that is not a session id");
  await hosts.stop(room);
  const removed = await run(["rm", room, "--yes"], null, 30_000);
  // A session that never got a prompt may have no history on disk: there is nothing left to delete.
  if (removed.code !== 0 && !/There is no session/.test(removed.out + removed.err)) throw new Error((removed.err.trim() || removed.out.trim()).split("\n").at(-1) || "could not delete the session");
});
// Git for the Changes panel: only in the folder of a session this app hosts, named by its room.
function sessionFolder(room: string): string {
  const entry = hosts.list().find((item) => item.room === room);
  if (!entry) throw new Error("this app does not host that session");
  return entry.folder;
}
ipcMain.handle("plural:git-status", (_event, room: string) => git.status(sessionFolder(room)));
ipcMain.handle("plural:git-diff", (_event, room: string, path: string) => git.diff(sessionFolder(room), String(path)));
ipcMain.handle("plural:git-discard-file", (_event, room: string, path: string) => git.discardFile(sessionFolder(room), String(path)));
ipcMain.handle("plural:git-discard-hunk", (_event, room: string, path: string, hunk: string) => git.discardHunk(sessionFolder(room), String(path), String(hunk)));
ipcMain.handle("plural:git-stage", (_event, room: string, paths: string[]) => git.stage(sessionFolder(room), Array.isArray(paths) ? paths.map(String) : []));
ipcMain.handle("plural:git-unstage", (_event, room: string, paths: string[]) => git.unstage(sessionFolder(room), Array.isArray(paths) ? paths.map(String) : []));
ipcMain.handle("plural:git-commit", (_event, room: string, message: string, all: boolean) => git.commit(sessionFolder(room), String(message), all === true));
ipcMain.handle("plural:copy", (_event, text: string) => clipboard.writeText(text));
// Read only when the join window opens, to offer a link the person just copied.
ipcMain.handle("plural:paste", async () => (await clipboard.readText()).slice(0, 4096));
// Shows a folder in Finder without opening anything in it (an app bundle, a script).
ipcMain.handle("plural:reveal", (_event, folder: unknown) => {
  if (typeof folder !== "string" || folder === "" || !isAbsolute(folder)) return "not a folder";
  try {
    if (!statSync(folder).isDirectory()) return "not a folder";
  } catch {
    return "not a folder";
  }
  shell.showItemInFolder(folder);
  return "";
});
// A picture from the chat, as the page has it: checked to be a picture by its bytes, kept to the
// host's size limit, and named after its file without any folder in the name.
const IMAGE_BYTES = 25_000_000;
function chatImage(name: unknown, data: unknown): { name: string; data: Uint8Array } | null {
  if (typeof name !== "string" || !(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > IMAGE_BYTES) return null;
  const starts = (bytes: number[], at = 0) => bytes.every((byte, index) => data[at + index] === byte);
  const ext = starts([0x89, 0x50, 0x4e, 0x47]) ? "png" : starts([0xff, 0xd8, 0xff]) ? "jpg" : starts([0x47, 0x49, 0x46, 0x38]) ? "gif" : starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8) ? "webp" : null;
  if (ext === null) return null;
  const stem = basename(name).replace(/[^\p{L}\p{N} ._-]/gu, "_").replace(/^\.+/, "").replace(/\.[^.]*$/, "").slice(0, 120) || "image";
  return { name: `${stem}.${ext}`, data };
}
ipcMain.handle("plural:image-save", async (_event, name: unknown, data: unknown) => {
  const image = chatImage(name, data);
  if (image === null) return null;
  const options: Electron.SaveDialogOptions = { defaultPath: join(app.getPath("downloads"), image.name) };
  const picked = main ? await dialog.showSaveDialog(main, options) : await dialog.showSaveDialog(options);
  if (picked.canceled || picked.filePath === undefined) return null;
  writeFileSync(picked.filePath, image.data);
  return picked.filePath;
});
ipcMain.handle("plural:image-open", async (_event, name: unknown, data: unknown) => {
  const image = chatImage(name, data);
  if (image === null) return "not a picture";
  const folder = join(tmpdir(), "plural-images", String(Date.now()));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, image.name);
  writeFileSync(path, image.data, { mode: 0o600 });
  // The default viewer for a picture: Preview on a Mac.
  return shell.openPath(path);
});
ipcMain.handle("plural:open-url", (_event, url: string) => (/^https:\/\/(t\.me|plrl\.host|github\.com|skills\.sh|docs\.plrl\.host)\//.test(url) ? shell.openExternal(url) : undefined));
const login = new Login();
const INSTALL = "curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/main/install.sh | sh";
ipcMain.handle("plural:engine", async () => {
  const found = await engine();
  // A check that failed says nothing about the account.
  if (found.engine.installed && found.engine.problem === null) analytics?.setAccount(found.account);
  return found;
});
ipcMain.handle("plural:teams", () => teams());
ipcMain.handle("plural:team-use", (_event, id: string) => useTeam(id));
ipcMain.handle("plural:team-create", async (_event, name: string, member: string) => {
  const made = await teamCreate(String(name), String(member));
  if (made.ok) analytics?.track("team_created");
  return made;
});
ipcMain.handle("plural:team-join", async (_event, code: string, member: string, relay: string | null) => {
  const joined = await teamJoin(String(code), String(member), relay ? String(relay) : null);
  if (joined.ok) analytics?.track("team_joined");
  return joined;
});
ipcMain.handle("plural:team-invite", () => teamInvite());
ipcMain.handle("plural:team-members", () => teamMembers());
ipcMain.handle("plural:team-leave", () => teamLeave());
ipcMain.handle("plural:tunnel-tools", () => tunnelTools());
ipcMain.handle("plural:team-hosted", () => hostedTeam());
ipcMain.handle("plural:team-host", (event, name: string, member: string, kind: string) =>
  hostTeam(
    String(name),
    String(member),
    kind === "ngrok" ? "ngrok" : "cloudflared",
    (text) => event.sender.isDestroyed() || event.sender.send("plural:team-host-step", text),
    () => main?.isDestroyed() || main?.webContents.send("plural:team-hosted-changed"),
  ),
);
ipcMain.handle("plural:team-host-stop", () => stopHosting());
ipcMain.handle("plural:install-engine", () => {
  // The installer runs where the person sees it, in their own terminal, never hidden in the app.
  if (process.platform === "darwin") {
    execFile("osascript", ["-e", `tell application "Terminal" to do script "${INSTALL}"`, "-e", 'tell application "Terminal" to activate']);
    return { opened: true, command: INSTALL };
  }
  return { opened: false, command: INSTALL };
});
ipcMain.handle("plural:login", () => {
  login.start((event) => {
    if (event.url) void shell.openExternal(event.url);
    main?.webContents.send("plural:login-event", event);
  });
});
ipcMain.handle("plural:login-cancel", () => login.cancel());
ipcMain.handle("plural:logout", async () => {
  await logout();
  analytics?.setAccount({ linked: false, email: null });
});
ipcMain.handle("plural:catalog", () => catalog());
ipcMain.handle("plural:agent-key", (_event, provider: string, key: string) => agent.key(provider, key));
ipcMain.handle("plural:agent-forget-key", (_event, provider: string) => agent.forgetKey(provider));
ipcMain.handle("plural:agent-use", async (_event, provider: string, model: string | null) => {
  const used = await agent.use(provider, model);
  if (used.ok) analytics?.track("agent_configured", { provider: providerKey(String(provider)), model_family: modelFamily(model) });
  return used;
});
ipcMain.handle("plural:agent-test", (_event, provider: string, model: string | null) => agent.test(provider, model));
ipcMain.handle("plural:agent-install", (_event, part: string) => agent.install(part));
ipcMain.handle("plural:agent-sign-in", (_event, tool: string) => agent.signIn(tool));
ipcMain.handle("plural:voice", () => voiceStatus());
ipcMain.handle("plural:transcribe", async (_event, audio: Uint8Array, lang: string) => {
  const heard = await transcribe(audio, String(lang));
  if (heard.ok) analytics?.track("voice_used", { engine: heard.engine });
  return heard;
});
ipcMain.handle("plural:telegram", () => telegram?.current());
ipcMain.handle("plural:telegram-connect", async (_event, token: string | null) => {
  const status = await telegram?.connect(token);
  if (status?.state === "on") analytics?.track("telegram_connected");
  return status;
});
// Usage data: what the page may ask for is checked against the schema here, then sent from this process.
ipcMain.handle("plural:analytics", () => analytics?.status() ?? null);
ipcMain.handle("plural:analytics-consent", (_event, on: unknown) => analytics?.setConsent(on === true) ?? null);
ipcMain.handle("plural:analytics-heard", (_event, answer: unknown) => analytics?.setHeardFrom(answer));
ipcMain.handle("plural:analytics-first-run", () => analytics?.firstRun());
ipcMain.on("plural:track", (_event, name: unknown, properties: unknown) => {
  if (isEventName(name) && FROM_PAGE.has(name)) analytics?.track(name, properties);
});
ipcMain.handle("plural:telegram-disconnect", () => telegram?.disconnect());
ipcMain.handle("plural:telegram-forget", () => telegram?.forget());

nativeTheme.on("updated", () => main?.setBackgroundColor(backgroundColor()));

app.whenReady().then(() => {
  // The packaged app carries its icon in the bundle; while developing, give the dock the same one.
  const devIcon = join(__dirname, "..", "build", "icon.png");
  if (!app.isPackaged && process.platform === "darwin" && existsSync(devIcon)) app.dock?.setIcon(devIcon);
  analytics = new Analytics(join(app.getPath("userData"), "analytics.json"), app.getVersion(), analyticsAllowed(app.isPackaged), { os: process.platform, arch: process.arch });
  menu();
  main = createWindow();
  telegram = new TelegramBridge(join(app.getPath("userData"), "telegram-token.bin"), (status) => main?.webContents.send("plural:telegram-status", status));
  tray = new PluralTray(
    (action: TrayAction) => {
      if (action.action === "mission") toPage("mission");
      else if (action.action === "quick") toPage("quick-prompt");
      else if (action.action === "open") toPage("tray", action);
      // Answering goes through the page, which knows the session; it comes back if it was closed.
      else if (main && !main.isDestroyed()) main.webContents.send("plural:menu", "tray", action);
      else toPage("tray", action);
    },
    () => void showMain(),
    () => app.quit(),
    QUICK,
  );
  if (QUICK && !globalShortcut.register(QUICK, () => toPage("quick-prompt"))) console.warn(`could not register ${QUICK} for the quick prompt`);
  // A bot connected before comes back with the app.
  if (telegram.current().hasToken) void telegram.connect(null);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) main = createWindow();
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  tray?.destroy();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// Stopped from a terminal, the app still stops the hosts it started.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.quit());

let quitting = false;
app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  // Stopping hosts, the chat bridge and a hosted team gets a few seconds; a part that hangs must not
  // keep the app from quitting.
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, 5000));
  void Promise.race([Promise.allSettled([hosts.stopAll(), telegram?.disconnect(), stopHosting(), analytics?.flush()]), deadline]).finally(() => app.exit(0));
});
