// The Plural desktop app: one window over the sessions this computer hosts. The window layout
// and titlebar follow T3 Code (https://github.com/pingdotgg/t3code, MIT License).
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, session, shell, systemPreferences, webFrameMain } from "electron";
import { existsSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, isAbsolute, resolve } from "node:path";
import { forwardStarting, replaceStaleDaemon, sendStarting } from "@plural/engine/daemon-start";
import { sendTrusted } from "@plural/engine/daemon-forward";
import { FetchedWork, roomChange, StartedHere } from "./rooms";
import { engine, Login, logout, run } from "./services";
import { isSignInUrl, openedLink, opensOnRequest, SCHEME } from "./links";
import { accelerators, savedKeys, saveKeys } from "./shortcuts";
import { PluralTray, type TrayAction, type TrayPayload } from "./tray";
import { transcribe, voiceStatus } from "./voice";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { keptHostCommand, Updater } from "./update";
import * as git from "./git";
import { binaryPath, isLookedAt, outsidePath } from "./documents";
import { installedEditors, openInEditor } from "./editors";
import * as gitHistory from "./gitHistory";
import { frontGroup, macLocale, personShell, shellEnvironment, Terminals, type Pty } from "./terminals";
import { Browser, keepLocalFresh, type PageStep } from "./browser";
import { Analytics, analyticsAllowed } from "./analytics";
import { FROM_PAGE, type GitAction, isEventName, modelFamily, providerKey } from "../../app/src/lib/analytics-schema";
import { NOT_SENT } from "../../app/src/lib/report-schema";

const DEV_URL = process.env["PLURAL_GUI_DEV_URL"];
// Whether a page is the app's own: its built page from disk, or the dev server.
const own = (url: string): boolean => (DEV_URL ? url.startsWith(DEV_URL) : url.startsWith("file://"));

// Opened from the Dock, the app gets launchd's short PATH; the installer puts plural here.
// Not on Windows: its PATH is split by semicolons and holds colons, and these folders are not there.
if (process.platform !== "win32") {
  const extra = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  process.env["PATH"] = [...(process.env["PATH"] ?? "").split(":").filter(Boolean), ...extra.filter((dir) => !(process.env["PATH"] ?? "").includes(dir))].join(":");
}
// While developing in the Plural repository (this app is its desktop/ folder, or PLURAL_REPO
// names another checkout), the app uses that checkout's engine, which has the newest protocol;
// installed, it uses plural from PATH. An engine path left by the app this one updated from
// may be gone, so it is dropped before anything reads it.
if (keptHostCommand(process.env["PLURAL_HOST_CMD"], existsSync) === undefined) delete process.env["PLURAL_HOST_CMD"];
const onWindows = process.platform === "win32";
const repoHost = join(process.env["PLURAL_REPO"] ?? join(__dirname, "..", ".."), ".venv", ...(onWindows ? ["Scripts", "plural.exe"] : ["bin", "plural"]));
if (!process.env["PLURAL_HOST_CMD"] && existsSync(repoHost)) process.env["PLURAL_HOST_CMD"] = repoHost;
// The installed app carries its own engine (the frozen plural of the same release), so a download is all a person needs.
// Something the person set, or the checkout above, wins; an app built without one falls back to plural from PATH.
const bundledHost = join(process.resourcesPath, "plural", onWindows ? "plural.exe" : "plural");
if (app.isPackaged && !process.env["PLURAL_HOST_CMD"] && existsSync(bundledHost)) process.env["PLURAL_HOST_CMD"] = bundledHost;
const usesBundledHost = process.env["PLURAL_HOST_CMD"] === bundledHost;
// Updating itself (update.ts): only the installed app on a Mac, which knows where its own bundle is.
const bundle = resolve(dirname(app.getPath("exe")), "..", "..");
const canUpdate = app.isPackaged && process.platform === "darwin" && bundle.endsWith(".app");
const updater = new Updater({
  supported: canUpdate,
  current: app.getVersion(),
  arch: process.arch,
  bundle,
  unpack: async (zip, folder) => void (await promisify(execFile)("/usr/bin/ditto", ["-x", "-k", zip, folder])),
  onChange: (status) => {
    if (main && !main.isDestroyed()) main.webContents.send("plural:update", status);
  },
});
/** Whether the app opens again once the new one is in place: only when the person asked for the restart. */
let reopen = false;
function restartToUpdate(): void {
  if (updater.status().stage !== "ready") return;
  reopen = true;
  app.quit();
}

async function updateFromMenu(): Promise<void> {
  const state = await updater.check();
  const window = main && !main.isDestroyed() ? main : undefined;
  const say = (options: Electron.MessageBoxOptions) => (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
  if (state.stage === "ready") {
    const answer = await say({ type: "question", message: `Plural ${state.latest} is ready`, detail: "Restart now, or it installs when you quit Plural.", buttons: ["Restart", "Later"], defaultId: 0, cancelId: 1 });
    if (answer.response === 0) restartToUpdate();
  } else if (state.stage === "downloading") {
    await say({ type: "info", message: `Plural ${state.latest} is downloading`, detail: "You can keep working. Plural says when it is ready." });
  } else if (state.problem !== null) {
    await say({ type: "warning", message: "Plural could not update", detail: state.problem });
  } else {
    await say({ type: "info", message: "Plural is up to date", detail: `Version ${state.current}.` });
  }
}

ipcMain.handle("plural:update-check", () => updater.check());
ipcMain.on("plural:update-restart", () => restartToUpdate());

// The rooms this app started on the daemon: they end with the app (ADR 0022).
const started = new StartedHere();
const fetched = new FetchedWork();
// Whether the system opened the app when the person logged in (macOS and Windows tell it; the choice is the File menu's).
const startedAtLogin = process.platform === "darwin" ? app.getLoginItemSettings().wasOpenedAtLogin : process.argv.includes("--hidden");
const canOpenAtLogin = app.isPackaged && (process.platform === "darwin" || process.platform === "win32");
let main: BrowserWindow | null = null;
let tray: PluralTray | null = null;
let analytics: Analytics | null = null;
// PLURAL_QUICK_SHORTCUT picks the quick prompt's global shortcut over the one in Settings; "off" turns it off.
const QUICK_ENV = process.env["PLURAL_QUICK_SHORTCUT"] || null;
let keys = accelerators(null);
let globalQuick: string | null = null;
const keysFile = () => join(app.getPath("userData"), "shortcuts.json");
const quickKeys = () => (QUICK_ENV === null ? keys["quick-prompt"] : QUICK_ENV === "off" ? null : QUICK_ENV);

/** Has the system open the quick prompt on its keys, from any app; false when it would not. */
function registerQuick(): boolean {
  const wanted = quickKeys();
  if (wanted === globalQuick) return true;
  if (globalQuick !== null) globalShortcut.unregister(globalQuick);
  globalQuick = null;
  if (wanted === null) return true;
  try {
    if (globalShortcut.register(wanted, () => toPage("quick-prompt"))) globalQuick = wanted;
  } catch {
    // Not a shortcut Electron knows (PLURAL_QUICK_SHORTCUT is taken as it is).
  }
  if (globalQuick === null) console.warn(`could not register ${wanted} for the quick prompt`);
  return globalQuick !== null;
}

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

// A `plural://` link from a web page: the page says what it opens and asks before anything happens.
// It waits here until the page takes it, so a link that starts the app is not sent before the page listens.
let linkWaiting: string | null = null;
function openLink(arg: unknown): void {
  const asked = openedLink(arg);
  if (asked === null) return;
  linkWaiting = asked;
  if (app.isReady()) toPage("open-link");
}
ipcMain.handle("plural:opened-link", () => {
  const link = linkWaiting;
  linkWaiting = null;
  return link;
});
// Only the installed app takes the scheme: a development build taking it would steal it from the installed one.
if (app.isPackaged) {
  // Windows and Linux start a second copy for a link; it hands the link over and leaves.
  if (!app.requestSingleInstanceLock()) app.exit(0);
  app.setAsDefaultProtocolClient(SCHEME);
}
app.on("second-instance", (_event, argv) => {
  const link = argv.find((arg) => openedLink(arg) !== null);
  if (link === undefined) showMain();
  else openLink(link);
});
// macOS hands the link to the running app, before it is ready too when the link started it.
app.on("open-url", (event, url) => {
  event.preventDefault();
  openLink(url);
});
openLink(process.argv.find((arg) => openedLink(arg) !== null));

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
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 13, y: 13 } }
      : { titleBarStyle: "hidden" as const, titleBarOverlay: { height: 40, color: "#00000000", symbolColor: "#888" } }),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The built-in browser's pages (browser.ts), which alone may be attached and only as it allows.
      webviewTag: true,
    },
  });
  browser.watch(window);
  window.once("ready-to-show", () => window.show());
  // Full screen hides the window buttons, so the page takes back the room it leaves for them.
  const fullScreen = () => window.webContents.send("plural:menu", "full-screen", window.isFullScreen());
  window.on("enter-full-screen", fullScreen);
  window.on("leave-full-screen", fullScreen);
  window.webContents.on("did-finish-load", fullScreen);
  // Off the Mac the app ends with its window: asked once it is closed, a no would leave the app without one.
  window.on("close", (event) => {
    if (process.platform === "darwin" || quitting || systemEnds()) return;
    agreed = endsRunning();
    if (!agreed) event.preventDefault();
  });
  window.on("closed", () => {
    if (main === window) main = null;
    terminals.detachAll();
    // The page that watched approvals is gone; the tray must not offer stale ones.
    tray?.update({ items: [], strings: undefined } as unknown as TrayPayload);
  });
  window.webContents.on("render-process-gone", () => {
    tray?.update({ items: [], strings: undefined } as unknown as TrayPayload);
    terminals.detachAll();
  });
  // A page that starts over attaches to its terminals again; until then no program waits for it to read.
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) terminals.detachAll();
  });
  // Only the app itself may use the microphone (voice) and show alerts; a previewed site gets nothing.
  const forApp = (permission: string) => permission === "media" || permission === "notifications";
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const top = details.requestingUrl ?? "";
    callback(forApp(permission) && contents === window.webContents && (details.isMainFrame ?? true) && own(top) && !("mediaTypes" in details && (details.mediaTypes ?? []).includes("video")));
  });
  window.webContents.session.setPermissionCheckHandler((_contents, permission, origin, details) => forApp(permission) && (details.isMainFrame ?? true) && own(origin));
  // A frame (the preview) may only show web pages, and the one page of the app that is made for a frame:
  // the sandboxed one the site built from the agent's files is written into.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !/^https?:/.test(event.url) && event.url !== "about:blank" && event.url !== new URL("assets/canvas-frame.html", window.webContents.getURL()).href) event.preventDefault();
  });
  // A page that does not load in a frame leaves the frame blank and tells the app's page nothing: a
  // site that forbids being shown inside another page (X-Frame-Options, frame-ancestors) is the usual
  // case. The page is told the address and the reason's number, so the preview says so.
  window.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame, processId, routingId) => {
    // Only a frame of the app's own page: one inside the previewed site (an ad, a widget) is that site's business.
    const own = webFrameMain.fromId(processId, routingId)?.parent === window.webContents.mainFrame;
    if (own && !isMainFrame && /^https?:/.test(url) && code !== -3) window.webContents.send("plural:frame-failed", url, code);
  });
  // Development aid: PLURAL_GUI_CAPTURE=<file.png> saves what the window shows a few seconds in.
  const capture = process.env["PLURAL_GUI_CAPTURE"];
  if (capture) {
    window.webContents.once("did-finish-load", () => {
      setTimeout(() => void window.webContents.capturePage().then((image) => writeFileSync(capture, image.toPNG())), Number(process.env["PLURAL_GUI_CAPTURE_MS"] ?? 4000));
    });
  }
  // Links the agent writes open in the browser, never inside the app. Only the app's own page can ask: every frame
  // in it is sandboxed without `allow-popups`, since the details here do not say which frame asked.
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

/** The developer tools in a window of their own: docked, as Electron opens them on a Mac, they squeeze the page. */
function toggleDevTools(): void {
  const contents = main?.webContents;
  if (contents?.isDevToolsOpened()) contents.closeDevTools();
  else contents?.openDevTools({ mode: "detach" });
}

function menu(): void {
  const key = (accelerator: string | null) => (accelerator === null ? {} : { accelerator });
  const quick = quickKeys();
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        { label: "New Session…", ...key(keys["new-session"]), click: () => main?.webContents.send("plural:menu", "new-session") },
        { label: "Join a Session…", ...key(keys["join-session"]), click: () => main?.webContents.send("plural:menu", "join-session") },
        ...(canUpdate ? [{ label: "Check for Updates…", click: () => void updateFromMenu() }] : []),
        { type: "separator" },
        { label: "Mission Control", ...key(keys.mission), click: () => main?.webContents.send("plural:menu", "mission") },
        { label: "Quick Prompt…", ...(quick === null ? {} : { accelerator: quick, registerAccelerator: false }), click: () => toPage("quick-prompt") },
        ...(canOpenAtLogin
          ? [
              {
                label: "Open at Login",
                type: "checkbox" as const,
                checked: app.getLoginItemSettings().openAtLogin,
                click: (item: Electron.MenuItem) => app.setLoginItemSettings({ openAtLogin: item.checked, ...(process.platform === "win32" ? { args: ["--hidden"] } : {}) }),
              },
            ]
          : []),
        { type: "separator" },
        process.platform === "darwin" ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      // Electron's own View menu, but for the developer tools.
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { label: "Toggle Developer Tools", accelerator: process.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I", click: toggleDevTools },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "Report a Problem…", click: () => toPage("report") }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// The shortcuts as Settings has them; `recording` lets the system-wide one go while new keys are pressed there.
ipcMain.handle("plural:shortcuts", (event, chosen: unknown, recording: unknown) => {
  event.sender.setIgnoreMenuShortcuts(recording === true);
  if (recording === true) {
    if (globalQuick !== null) globalShortcut.unregister(globalQuick);
    globalQuick = null;
    return "on";
  }
  keys = accelerators(chosen);
  saveKeys(keysFile(), chosen);
  menu();
  tray?.setKeys(quickKeys(), keys.mission);
  const registered = registerQuick();
  return QUICK_ENV !== null ? "env" : registered ? "on" : "taken";
});

// What waits for the person, for the menu bar icon.
ipcMain.on("plural:tray", (_event, payload: unknown) => {
  const valid = typeof payload === "object" && payload !== null && Array.isArray((payload as TrayPayload).items) && typeof (payload as TrayPayload).strings === "object";
  if (valid) tray?.update(payload as TrayPayload);
});
ipcMain.handle("plural:whoami", () => ({ name: userInfo().username, platform: process.platform }));
// Until macOS lets Plural itself use the microphone, a page gets silence rather than an error: ask once, then say.
ipcMain.handle("plural:microphone", async () => {
  if (process.platform !== "darwin") return true;
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return true;
  if (status === "not-determined") return systemPreferences.askForMediaAccess("microphone");
  return false;
});
// The person chooses in the app's own dialog, and the main process tells the daemon which folder it was: the
// page only ever holds the id it gets back, never a path it could name itself (ADR 0022).
ipcMain.handle("plural:pick-folder", async () => {
  const options: Electron.OpenDialogOptions = { title: "Open a project folder", properties: ["openDirectory", "createDirectory"] };
  const picked = main ? await dialog.showOpenDialog(main, options) : await dialog.showOpenDialog(options);
  const path = picked.canceled ? undefined : picked.filePaths[0];
  if (path === undefined) return null;
  const reply = await sendStarting({ method: "POST", path: "/v1/folders", body: { path } });
  const found = reply.body as { folder?: unknown; name?: unknown; path?: unknown; error?: { message?: unknown } } | undefined;
  if (reply.status !== 200 || typeof found?.folder !== "string") throw new Error(typeof found?.error?.message === "string" ? found.error.message : "Plural's engine did not take that folder.");
  // The path the daemon names (symlinks resolved) is the one the lists of sessions and rooms use too.
  return { folder: found.folder, name: typeof found.name === "string" ? found.name : basename(path), path: typeof found.path === "string" ? found.path : path };
});
// The page's calls to the engine's daemon, sent over its socket (ADR 0022). Only the app's own page may ask, and
// only for what `daemon-routes` lists; the main process adds nothing the page chose, no header, no address.
ipcMain.handle("plural:daemon", async (event, request: unknown) => {
  if (main === null || event.senderFrame !== main.webContents.mainFrame || !own(event.senderFrame?.url ?? "")) {
    return { status: 0, body: { error: { code: "not_allowed", message: "Only the app's own page may ask the engine." } } };
  }
  const reply = await forwardStarting(request);
  const begun = started.observe(request as Record<string, unknown>, reply);
  fetched.observe(request as Record<string, unknown>, reply);
  const change = roomChange(request as Record<string, unknown>, reply);
  if (change !== null) terminals.follow(change);
  if (begun !== null) analytics?.track("session_started", { share: begun.local ? "local" : "relay", resumed: begun.resumed });
  return reply;
});
// The official MCP registry, read here so the page needs no cross-origin access.
ipcMain.handle("plural:mcp-registry", async (_event, query: string, cursor: string | null) => {
  const params = new URLSearchParams({ limit: "30", version: "latest" });
  if (query.trim()) params.set("search", query.trim());
  if (cursor) params.set("cursor", cursor);
  const response = await fetch(`https://registry.modelcontextprotocol.io/v0.1/servers?${params}`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`the MCP registry answered ${response.status}`);
  return response.json();
});
// Git for the Changes panel: only in the folder of a session this app started, named by its room. The daemon says
// where a room works.
async function sessionFolder(room: string): Promise<string> {
  if (!started.has(room)) throw new Error("this app does not host that session");
  return roomFolder(room);
}
// The folder a room hosted on this computer works in, a terminal's room too; with `saved`, also a stopped room's
// that this computer keeps (the daemon says where it worked only on the app's own socket).
async function roomFolder(room: string, saved = false): Promise<string> {
  const reply = await sendStarting({ method: "GET", path: "/v1/rooms" });
  const rooms = (reply.body as { rooms?: { room?: unknown; project?: { path?: unknown } }[] } | undefined)?.rooms ?? [];
  const path = rooms.find((item) => item.room === room)?.project?.path;
  if (typeof path === "string") return path;
  if (saved) {
    const kept = await sendStarting({ method: "GET", path: "/v1/sessions" });
    const sessions = (kept.body as { sessions?: { room?: unknown; workspace?: unknown }[] } | undefined)?.sessions ?? [];
    const workspace = sessions.find((item) => item.room === room)?.workspace;
    if (typeof workspace === "string") return workspace;
  }
  throw new Error("the engine does not know where that session works");
}
// One of the folder's repositories, named by its path in it; "" is the folder itself.
async function repository(room: string, repo: string): Promise<string> {
  return git.repositoryFolder(await sessionFolder(room), String(repo));
}
/** Counts what a person did with git once it is done: the kind of it, nothing of the repository. */
async function counted<T>(action: GitAction, work: Promise<T>): Promise<T> {
  const done = await work;
  analytics?.track("git_used", { action });
  return done;
}
ipcMain.handle("plural:git-repositories", async (_event, room: string) => git.repositories(await sessionFolder(room)));
ipcMain.handle("plural:git-status", async (_event, room: string, repo: string) => git.status(await repository(room, repo)));
ipcMain.handle("plural:git-diff", async (_event, room: string, repo: string, path: string, from: string | null) => git.diff(await repository(room, repo), String(path), from === null ? null : String(from)));
ipcMain.handle("plural:git-discard-file", async (_event, room: string, repo: string, path: string) => git.discardFile(await repository(room, repo), String(path)));
ipcMain.handle("plural:git-discard-hunk", async (_event, room: string, repo: string, path: string, hunk: string) => git.discardHunk(await repository(room, repo), String(path), String(hunk)));
ipcMain.handle("plural:git-stage-hunk", async (_event, room: string, repo: string, path: string, hunk: string) => git.stageHunk(await repository(room, repo), String(path), String(hunk)));
ipcMain.handle("plural:git-unstage-hunk", async (_event, room: string, repo: string, path: string, hunk: string) => git.unstageHunk(await repository(room, repo), String(path), String(hunk)));
ipcMain.handle("plural:git-stage", async (_event, room: string, repo: string, paths: string[]) => git.stage(await repository(room, repo), Array.isArray(paths) ? paths.map(String) : []));
ipcMain.handle("plural:git-unstage", async (_event, room: string, repo: string, paths: string[]) => git.unstage(await repository(room, repo), Array.isArray(paths) ? paths.map(String) : []));
ipcMain.handle("plural:git-commit", async (_event, room: string, repo: string, message: string, all: boolean) => counted("commit", git.commit(await repository(room, repo), String(message), all === true)));
ipcMain.handle("plural:git-branches", async (_event, room: string, repo: string) => git.branches(await repository(room, repo)));
ipcMain.handle("plural:git-switch", async (_event, room: string, repo: string, ref: string) => counted("branch_switched", git.switchBranch(await repository(room, repo), String(ref))));
ipcMain.handle("plural:git-create-branch", async (_event, room: string, repo: string, name: string) => counted("branch_created", git.createBranch(await repository(room, repo), String(name))));
ipcMain.handle("plural:git-fetch", async (_event, room: string, repo: string) => git.fetchRemote(await repository(room, repo)));
ipcMain.handle("plural:git-pull", async (_event, room: string, repo: string) => counted("pull", git.pull(await repository(room, repo))));
ipcMain.handle("plural:git-push", async (_event, room: string, repo: string) => counted("push", git.push(await repository(room, repo))));
ipcMain.handle("plural:git-undo-commit", async (_event, room: string, repo: string, sha: string) => counted("commit_undone", git.undoCommit(await repository(room, repo), String(sha))));
/** A side of a conflict as the page names it; anything else is refused, not guessed. */
function oneOf<Side extends string>(sides: readonly Side[], side: unknown): Side {
  const found = sides.find((item) => item === side);
  if (found === undefined) throw new Error("that is not a side of a conflict");
  return found;
}
ipcMain.handle("plural:git-resolve-conflict", async (_event, room: string, repo: string, path: string, index: number, text: string, take: string) => counted("conflict_resolved", git.resolveConflict(await repository(room, repo), String(path), Number(index), String(text), oneOf(["ours", "theirs", "both"], take))));
ipcMain.handle("plural:git-resolve-file", async (_event, room: string, repo: string, path: string, take: string) => counted("conflict_resolved", git.resolveFile(await repository(room, repo), String(path), oneOf(["ours", "theirs"], take))));
ipcMain.handle("plural:git-log", async (_event, room: string, repo: string, path: string | null, skip: number) => gitHistory.log(await repository(room, repo), path === null ? null : String(path), Number(skip)));
ipcMain.handle("plural:git-commit-detail", async (_event, room: string, repo: string, sha: string) => gitHistory.commitDetail(await repository(room, repo), String(sha)));
ipcMain.handle("plural:git-commit-diff", async (_event, room: string, repo: string, sha: string, path: string, from: string | null) => gitHistory.commitDiff(await repository(room, repo), String(sha), String(path), from === null ? null : String(from)));
ipcMain.handle("plural:git-work", async (_event, room: string, repo: string, base: string | null) => gitHistory.work(await repository(room, repo), base === null ? null : String(base)));
ipcMain.handle("plural:git-between", (_event, base: string, head: string) => gitHistory.between(fetched.folder(String(base), String(head)), String(base), String(head)));
ipcMain.handle("plural:git-blame", async (_event, room: string, repo: string, path: string, before: string | null) => gitHistory.blame(await repository(room, repo), String(path), before === null ? null : String(before)));
ipcMain.handle("plural:git-stashes", async (_event, room: string, repo: string) => gitHistory.stashes(await repository(room, repo)));
ipcMain.handle("plural:git-stash", async (_event, room: string, repo: string, message: string) => counted("stashed", gitHistory.stash(await repository(room, repo), String(message))));
ipcMain.handle("plural:git-apply-stash", async (_event, room: string, repo: string, sha: string, drop: boolean) => gitHistory.applyStash(await repository(room, repo), String(sha), drop === true));
ipcMain.handle("plural:git-drop-stash", async (_event, room: string, repo: string, sha: string) => gitHistory.dropStash(await repository(room, repo), String(sha)));
// The terminals of the sessions hosted here (ADR 0043). They are this process's: the engine, which other pages and
// paired devices reach, does not know of them. node-pty is loaded with the first one, from beside the app.
let pty: { spawn(file: string, args: string[], options: Record<string, unknown>): Pty } | null = null;
const terminals = new Terminals({
  spawn: (command, at) => {
    pty ??= require(app.isPackaged ? join(process.resourcesPath, "pty") : join(__dirname, "pty")) as NonNullable<typeof pty>;
    const locale = process.platform === "darwin" ? macLocale(app.getSystemLocale(), existsSync) : null;
    // On Windows its own console program ends what runs in it; the system's needs a helper this app does not allow.
    return pty.spawn(command.file, command.args, { name: "xterm-256color", ...at, env: shellEnvironment(process.env, app.getVersion(), locale), useConptyDll: true });
  },
  front: frontGroup,
  shell: () => {
    let login: string | null = null;
    try {
      login = userInfo().shell;
    } catch {
      // No entry for this person: the environment names the shell.
    }
    return personShell(process.platform, process.env, login, existsSync);
  },
  folder: (room) => roomFolder(room),
  send: (event) => {
    if (main !== null && !main.isDestroyed()) main.webContents.send("plural:terminal", event);
  },
});
/** A shell is everything this person may do here, so each call is checked to be the app's own page, like the engine's. */
function fromOwnPage(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  return main !== null && event.senderFrame === main.webContents.mainFrame && own(event.senderFrame?.url ?? "");
}
ipcMain.handle("plural:terminal-list", (event, room: unknown) => (fromOwnPage(event) ? terminals.list(String(room)) : []));
ipcMain.handle("plural:terminal-open", (event, room: unknown, cols: unknown, rows: unknown) => (fromOwnPage(event) ? terminals.open(String(room), cols, rows) : { ok: false, problem: "failed", detail: "" }));
ipcMain.handle("plural:terminal-attach", (event, id: unknown) => (fromOwnPage(event) ? terminals.attach(String(id)) : null));
ipcMain.on("plural:terminal-write", (event, id: unknown, data: unknown) => fromOwnPage(event) && terminals.write(String(id), data));
ipcMain.on("plural:terminal-resize", (event, id: unknown, cols: unknown, rows: unknown) => fromOwnPage(event) && terminals.resize(String(id), cols, rows));
ipcMain.on("plural:terminal-seen", (event, id: unknown, count: unknown) => fromOwnPage(event) && terminals.seen(String(id), count));
ipcMain.on("plural:terminal-close", (event, id: unknown) => fromOwnPage(event) && terminals.close(String(id)));
ipcMain.on("plural:terminal-detach", (event, id: unknown) => fromOwnPage(event) && terminals.detach(String(id)));
// The built-in browser (ADR 0065): the agent's steps in a session's own pages, asked by the app's page alone.
const browser = new Browser({
  popup: (contents, url) => main?.webContents.send("plural:browser", { type: "popup", contents, url }),
  key: (contents, press) => main?.webContents.send("plural:browser", { type: "key", contents, press }),
});
ipcMain.handle("plural:browser-run", (event, room: unknown, contents: unknown, step: unknown) =>
  fromOwnPage(event) && typeof step === "object" && step !== null ? browser.run(String(room), Number(contents), step as PageStep) : { ok: false, text: "Only the app's own page may ask the browser.", site: null },
);
ipcMain.on("plural:browser-forget", (event, room: unknown) => fromOwnPage(event) && browser.forget(String(room)));
ipcMain.handle("plural:copy", (_event, text: string) => clipboard.writeText(text));
// Read only when the join window opens, to offer a link the person just copied.
ipcMain.handle("plural:paste", async () => (await clipboard.readText()).slice(0, 4096));
// Shows a room's folder in Finder without opening anything in it (an app bundle, a script). The page names the
// room; the daemon says which folder that is, so no other folder can be named.
ipcMain.handle("plural:reveal", async (_event, room: unknown) => {
  let folder: string;
  try {
    folder = await roomFolder(String(room), true);
    if (!isAbsolute(folder) || !statSync(folder).isDirectory()) return "not a folder";
  } catch {
    return "not a folder";
  }
  shell.showItemInFolder(folder);
  return "";
});
// The code editors on this computer, and a room's folder or a file of it opened in one of them.
// Each with its own icon, read from the app installed here: nothing of theirs ships with Plural.
const editorIcons = new Map<string, string | null>();
async function editorIcon(path: string): Promise<string | null> {
  const known = editorIcons.get(path);
  if (known !== undefined) return known;
  let icon: string | null = null;
  try {
    // The bundle's icon file by its name in Info.plist; an app that keeps its icon elsewhere gets none.
    const { stdout } = await promisify(execFile)("/usr/bin/plutil", ["-extract", "CFBundleIconFile", "raw", join(path, "Contents", "Info.plist")], { timeout: 5_000 });
    const name = basename(stdout.trim());
    const file = join(path, "Contents", "Resources", name.endsWith(".icns") ? name : `${name}.icns`);
    if (name !== "" && existsSync(file)) {
      const image = await nativeImage.createThumbnailFromPath(file, { width: 64, height: 64 });
      icon = image.isEmpty() ? null : image.toDataURL();
    }
  } catch {
    icon = null;
  }
  editorIcons.set(path, icon);
  return icon;
}
ipcMain.handle("plural:editors", async () => Promise.all(installedEditors().map(async ({ id, name, path }) => ({ id, name, icon: await editorIcon(path) }))));
ipcMain.handle("plural:open-in-editor", async (_event, id: unknown, room: unknown, file: unknown, line: unknown) => {
  const elsewhere = typeof file === "string" && isAbsolute(file) ? outsidePath(await sessionFile(room, file)) : null;
  if (elsewhere !== null) return openInEditor(id, null, elsewhere, line);
  const folder = await roomFolder(String(room), true).catch(() => null);
  return folder === null ? "not a folder" : openInEditor(id, folder, file, line);
});
// The daemon's answer to reading a file for the host of this room: it finds the file and keeps what is protected.
const sessionFile = (room: unknown, path: unknown) => forwardStarting({ method: "GET", path: `/v1/sessions/${encodeURIComponent(String(room))}/file?path=${encodeURIComponent(String(path))}` });
// A file the chat names that is not text (a PDF, a picture, a sheet), in the program this computer opens it with.
ipcMain.handle("plural:open-file", async (event, room: unknown, asked: unknown) => {
  if (!fromOwnPage(event)) return "not allowed";
  const path = binaryPath(await sessionFile(room, asked));
  if (path === null) return "no such file";
  // With no program for it, its folder.
  if (!isLookedAt(path) || (await shell.openPath(path)) !== "") shell.showItemInFolder(path);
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
ipcMain.handle("plural:open-url", (_event, url: string) => (opensOnRequest(url) ? shell.openExternal(url) : undefined));
const login = new Login();
// The installer as it was released with this version of the app, not whatever `main` holds today, installing the
// engine of the same version.
const INSTALL = `curl -fsSL https://raw.githubusercontent.com/Plural-Organization/Plural/v${app.getVersion()}/install.sh | PLURAL_VERSION=${app.getVersion()} sh`;
ipcMain.handle("plural:engine", async () => {
  await engineChecked;
  const found = await engine();
  // A check that failed says nothing about the account.
  if (found.engine.installed && found.account !== null) analytics?.setAccount(found.account);
  return found;
});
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
    if (isSignInUrl(event.url)) void shell.openExternal(event.url!);
    main?.webContents.send("plural:login-event", event);
  });
});
ipcMain.handle("plural:login-cancel", () => login.cancel());
ipcMain.handle("plural:logout", async () => {
  await logout();
  analytics?.setAccount({ linked: false, email: null });
});
ipcMain.handle("plural:voice", () => voiceStatus());
ipcMain.handle("plural:transcribe", async (_event, audio: Uint8Array, lang: string) => {
  const heard = await transcribe(audio, String(lang));
  if (heard.ok) analytics?.track("voice_used", { engine: heard.engine });
  return heard;
});
// Usage data: what the page may ask for is checked against the schema here, then sent from this process.
ipcMain.handle("plural:analytics", () => analytics?.status() ?? null);
ipcMain.handle("plural:analytics-consent", (_event, on: unknown) => analytics?.setConsent(on === true) ?? null);
ipcMain.handle("plural:analytics-heard", (_event, answer: unknown) => analytics?.setHeardFrom(answer));
ipcMain.handle("plural:analytics-first-run", () => analytics?.firstRun());
// An agent was set up: what is counted is a key for the provider and a family for the model, worked out here
// from what the page says, never the words themselves (ADR on usage data).
ipcMain.on("plural:agent-configured", (_event, provider: unknown, model: unknown) => {
  analytics?.track("agent_configured", { provider: providerKey(String(provider)), model_family: modelFamily(typeof model === "string" ? model : null) });
});
ipcMain.on("plural:track", (_event, name: unknown, properties: unknown) => {
  if (isEventName(name) && FROM_PAGE.has(name)) analytics?.track(name, properties);
});

ipcMain.handle("plural:report", (event, report: unknown) => {
  const allowed = main !== null && event.senderFrame === main.webContents.mainFrame && own(event.senderFrame?.url ?? "");
  return (allowed ? analytics?.sendReport(report) : undefined) ?? { ok: false, message: NOT_SENT };
});

nativeTheme.on("updated", () => main?.setBackgroundColor(backgroundColor()));

/** Settles once the engine that runs is this app's own. Calls to the daemon wait for it by themselves (daemon-start). */
let engineChecked: Promise<unknown> = Promise.resolve();
// The daemon outlives the app, so after an update the one running may be the old engine: it is ended, after a yes when
// rooms run on it, and the engine this app carries starts on the first call.
async function replaceOldEngine(): Promise<void> {
  await replaceStaleDaemon({
    expected: app.getVersion(),
    confirm: async (rooms) => {
      const detail = rooms === null ? "The engine that was running is older than this app. Restarting it ends the sessions open on it." : `The engine that was running is older than this app. Restarting it ends the ${rooms} session${rooms === 1 ? "" : "s"} open on it; you can continue them afterwards.`;
      // The question belongs to the window, so it waits for one still opening.
      const window = main;
      if (window !== null && !window.isDestroyed() && !window.isVisible()) await new Promise<void>((resolve) => void window.once("show", resolve).once("closed", resolve));
      const options: Electron.MessageBoxOptions = { type: "question", message: "Plural was updated", detail, buttons: ["Restart", "Not now"], defaultId: 0, cancelId: 1 };
      const answer = await (main && !main.isDestroyed() ? dialog.showMessageBox(main, options) : dialog.showMessageBox(options));
      return answer.response === 0;
    },
  });
}

app.whenReady().then(async () => {
  // The page shown to everyone is drawn for the host in the app's own page, from their server.
  keepLocalFresh(session.defaultSession);
  // The packaged app carries its icon in the bundle; while developing, give the dock the same one.
  const devIcon = join(__dirname, "..", "build", "icon.png");
  if (!app.isPackaged && process.platform === "darwin" && existsSync(devIcon)) app.dock?.setIcon(devIcon);
  analytics = new Analytics(join(app.getPath("userData"), "analytics.json"), app.getVersion(), analyticsAllowed(app.isPackaged), { os: process.platform, arch: process.arch });
  keys = accelerators(savedKeys(keysFile()));
  menu();
  void updater.clean();
  // Started at login, the app only brings the engine up for the web page and waits in the menu bar:
  // no window yet, so no renderer in memory until it is opened (the tray, the dock, a shortcut).
  if (!startedAtLogin) main = createWindow();
  if (usesBundledHost) engineChecked = replaceOldEngine().catch((error) => console.warn(`could not check the running engine: ${error instanceof Error ? error.message : String(error)}`));
  // The engine takes longer to start than the window: it starts beside it, not once the page asks for it.
  void forwardStarting({ method: "GET", path: "/v1/status" }).then((reply) => {
    if (reply.status === 0) console.warn(`could not start the engine: ${JSON.stringify(reply.body)}`);
  });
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
  );
  tray.setKeys(quickKeys(), keys.mission);
  registerQuick();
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
// Electron sets its own handlers as it starts, over any that were there: these come after them.
let ending = false;
// A shutdown can still be called off, by the person or by an app with unsaved work, and nothing says so. The system
// waits about a minute for the apps, so two minutes on this one is back to asking and updating as it quits.
const SHUTDOWN_MS = 120_000;
let shutdownUntil = 0;
const systemEnds = () => ending || Date.now() < shutdownUntil;
void app.whenReady().then(() => {
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      ending = true;
      app.quit();
    });
  powerMonitor.on("shutdown", () => (shutdownUntil = Date.now() + SHUTDOWN_MS));
});

// What runs in a terminal ends with the app, so quitting over it is asked first. Not when the system or a signal ends the app.
function endsRunning(): boolean {
  const running = terminals.busy();
  if (running.length === 0) return true;
  const options: Electron.MessageBoxSyncOptions = {
    type: "question",
    message: running.length === 1 ? `“${running[0]}” is still running in a terminal` : `${running.length} programs are still running in terminals`,
    detail: "Quitting Plural ends what runs in its terminals.",
    buttons: ["Quit", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  };
  return (main && !main.isDestroyed() ? dialog.showMessageBoxSync(main, options) : dialog.showMessageBoxSync(options)) === 0;
}

let quitting = false;
/** The person said yes as they closed the window, which then quits the app. */
let agreed = false;
app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  if (!systemEnds() && !agreed && !endsRunning()) {
    reopen = false;
    return;
  }
  quitting = true;
  // Not while the computer shuts down: it could cut the swap in half. The next start downloads it again.
  if (!systemEnds()) updater.install(reopen);
  terminals.closeAll();
  // Ending the rooms this app started gets a few seconds; a part that hangs must not
  // keep the app from quitting.
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, 5000));
  void Promise.race([Promise.allSettled([started.stopAll((asked) => sendTrusted(asked)), analytics?.flush()]), deadline]).finally(() => app.exit(0));
});
