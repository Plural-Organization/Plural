// The pages of the built-in browser (ADR 0065): what may load in one, and what the agent does there. A page is a
// `<webview>` of the app's own page: a process of its own, with none of the app's doors to this computer.
import { app, clipboard, Menu, session, webContents, type BrowserWindow, type Session, type WebContents } from "electron";
import { askedAgain, keyPress, siteOf, type KeyPress } from "./pageInput.ts";
import { outline, plain, type AXNode } from "./pageOutline.ts";

/** The person's own pages, with their sign-ins, which the agent never reaches. */
export const OWN_JAR = "persist:plural-browser";
/** The pages of one session's work: this computer's servers and what the agent opened. It lasts as long as the app. */
const WORK_JAR = /^plural-work-[A-Za-z0-9_-]{1,80}$/;
const isWork = (partition: string): boolean => WORK_JAR.test(partition);

const LOAD_MS = 20_000;
// One question to a page. What waits longer waits for good, and the tab with it.
const ANSWER_MS = 10_000;
const CONSOLE_LINES = 100;

const LOCAL_URLS = ["*://localhost/*", "*://127.0.0.1/*", "*://[::1]/*", "*://*.localhost/*"];
const isLocal = (site: string): boolean => site.startsWith("localhost:");

/** What is being built changes between two looks. A server that says nothing of keeping its files, or an hour, would have
 * the old script used again, even on a reload, and a fix look like it did nothing: this computer's pages ask each time. */
export function keepLocalFresh(jar: Session): void {
  jar.webRequest.onBeforeSendHeaders({ urls: LOCAL_URLS }, (details, callback) => callback({ requestHeaders: { "Cache-Control": "max-age=0", ...details.requestHeaders } }));
  jar.webRequest.onHeadersReceived({ urls: LOCAL_URLS }, (details, callback) => callback({ responseHeaders: askedAgain(details.responseHeaders ?? {}) }));
}

export interface PageStep {
  act: string;
  ref?: number | null;
  x?: number | null;
  y?: number | null;
  text?: string | null;
  accept?: boolean;
  /** The site the step was allowed on. */
  site?: string | null;
  /** The sites that may be read. */
  sites?: string[];
  /** The page was just opened on a yes for it: wherever that led may be read. */
  opened?: boolean;
}

export interface PageAnswer {
  ok: boolean;
  text: string;
  site: string | null;
  picture?: string;
  /** Its scripts run without an end: only a new page in its place helps. */
  stuck?: boolean;
  /** Where on the page it was done, to show the person. */
  at?: { x: number; y: number };
}

interface Kept {
  partition: string;
  console: string[];
  /** The numbered things of the last reading; a new page has none of them. */
  refs: number[];
  failed: { url: string; code: number; reason: string } | null;
  /** What the agent asked before and is not done yet: one thing after another. */
  before: Promise<unknown>;
  busy: boolean;
  /** What the page asked of the system while the agent acted, which was refused for it. */
  refused: string[];
  /** The key that comes is the agent's, not the person's. */
  pressing: boolean;
}

class NoAnswer extends Error {
  constructor() {
    super("the page does not answer: a script in it may run without an end. browser_open starts it anew");
  }
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// While the agent acts, a page's questions are answered here: a dialog of the system would stand before the person
// and hold the page. What it asked is told to the agent.
const HOLD_DIALOGS = (accept: boolean) => `(() => {
  const w = window; if (w.__pluralAsked) return;
  const was = { alert: w.alert, confirm: w.confirm, prompt: w.prompt, print: w.print }; const said = [];
  w.alert = (m) => { said.push("said: " + m); };
  w.confirm = (m) => { said.push("asked: " + m + " (answered ${accept ? "yes" : "no"})"); return ${accept}; };
  w.prompt = (m, d) => { said.push("asked for a text: " + m + " (${accept ? "its own suggestion was taken" : "cancelled"})"); return ${accept} ? (d ?? "") : null; };
  w.print = () => { said.push("asked to print, which was not done"); };
  w.__pluralAsked = () => { Object.assign(w, was); delete w.__pluralAsked; return said; };
})()`;
const LET_DIALOGS = "window.__pluralAsked ? window.__pluralAsked() : []";
// Settled: nothing in the page changed for a quarter of a second, or a second went by.
const QUIET = `new Promise((done) => {
  let timer = setTimeout(end, 250); const last = setTimeout(end, 1000);
  const seen = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(end, 250); });
  function end() { seen.disconnect(); clearTimeout(timer); clearTimeout(last); done(true); }
  seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
})`;

// A click, made in the page itself. A press of the browser's own mouse moves the keyboard into the page, and what the
// person is typing elsewhere goes with it. It lands on what is on top at that point, as a real one does.
const CLICK = `(x, y) => {
  let on = null; let root = document; let left = x; let top = y;
  for (;;) {
    on = root.elementFromPoint(left, top);
    while (on && on.shadowRoot) { const inner = on.shadowRoot.elementFromPoint(left, top); if (!inner || inner === on) break; on = inner; }
    if (!on || (on.tagName !== "IFRAME" && on.tagName !== "FRAME")) break;
    let inside = null; try { inside = on.contentDocument; } catch {}
    if (!inside) return "frame";
    const box = on.getBoundingClientRect(); left -= box.left + on.clientLeft; top -= box.top + on.clientTop; root = inside;
  }
  if (!on) return "nothing";
  if (on.closest(":disabled")) return "ok";
  if (on.closest("select")) return "select";
  const view = on.ownerDocument.defaultView;
  const common = { bubbles: true, cancelable: true, composed: true, view, clientX: left, clientY: top, screenX: view.screenX + left, screenY: view.screenY + top, button: 0, detail: 1 };
  const pointer = { ...common, detail: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
  on.dispatchEvent(new view.PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  if (on.dispatchEvent(new view.MouseEvent("mousedown", { ...common, buttons: 1 }))) {
    const holder = on.closest("a[href], button, input, textarea, select, summary, [tabindex], [contenteditable]:not([contenteditable='false'])");
    if (holder) holder.focus({ preventScroll: true });
    else if (on.ownerDocument.activeElement instanceof view.HTMLElement) on.ownerDocument.activeElement.blur();
  }
  on.dispatchEvent(new view.PointerEvent("pointerup", pointer));
  on.dispatchEvent(new view.MouseEvent("mouseup", common));
  if (on.isConnected) on.dispatchEvent(new view.MouseEvent("click", common));
  return "ok";
}`;

export interface BrowserSays {
  /** A page asked for a window of its own: it becomes a tab beside it. */
  popup: (contents: number, url: string) => void;
  /** Keys of the browser or the app, pressed while a page had them. */
  key: (contents: number, press: { key: string; code: string; meta: boolean; control: boolean; alt: boolean; shift: boolean }) => void;
}

// ⌘T, ⌘W, ⌘L, ⌘R, ⌘[ and ⌘] are the browser's while a page is in use, as in any browser.
const BROWSER_KEYS = new Set(["KeyT", "KeyW", "KeyL", "KeyR", "BracketLeft", "BracketRight"]);

export class Browser {
  private readonly kept = new Map<number, Kept>();
  /** The jars in use: which one a page is of is told by its session. */
  private readonly ready = new Map<Session, string>();

  constructor(private readonly says: BrowserSays) {}

  /** Watches the app's window for the pages it opens. */
  watch(window: BrowserWindow): void {
    window.webContents.on("will-attach-webview", (event, preferences, params) => {
      const partition = params["partition"] ?? "";
      if ((partition !== OWN_JAR && !isWork(partition)) || siteOf(params["src"] ?? "") === null) {
        event.preventDefault();
        return;
      }
      this.prepare(partition);
      delete preferences.preload;
      // Not see-through: a page without a colour of its own is white, as in any browser, and black in a picture otherwise.
      Object.assign(preferences, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, transparent: false, partition });
    });
    window.webContents.on("did-attach-webview", (_event, contents) => this.adopt(contents, this.ready.get(contents.session) ?? ""));
  }

  /** Forgets the sign-ins and the storage of a session's own pages. */
  forget(room: string): void {
    const [jar] = [...this.ready].find(([, partition]) => partition === `plural-work-${room}`) ?? [];
    void jar?.clearStorageData();
  }

  private prepare(partition: string): void {
    const jar = session.fromPartition(partition);
    if (this.ready.has(jar)) return;
    this.ready.set(jar, partition);
    // A site is told of the browser it is, not of Plural, which the relay alone needs to know.
    jar.setUserAgent(browserAgent());
    // A page gets no camera, place, notifications or the like; it may put text on the clipboard after a click.
    jar.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "clipboard-sanitized-write"));
    jar.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");
    // A person is asked where a file goes. For the agent nothing is saved, and no dialog stands before the person.
    jar.on("will-download", (event, item, contents) => {
      const kept = this.kept.get(contents.id);
      if (kept?.busy !== true) return;
      event.preventDefault();
      kept.refused.push(`wanted to save a file, “${item.getFilename()}”, which was not saved`);
    });
    keepLocalFresh(jar);
    const failed = (id: number | undefined, words: string) => id !== undefined && this.print(id, words);
    jar.webRequest.onCompleted((details) => void (details.statusCode >= 400 && failed(details.webContentsId, `request ${details.method} ${details.url} answered ${details.statusCode}`)));
    jar.webRequest.onErrorOccurred((details) => void (details.error !== "net::ERR_ABORTED" && failed(details.webContentsId, `request ${details.method} ${details.url} failed: ${details.error}`)));
  }

  private print(id: number, words: string): void {
    const kept = this.kept.get(id);
    if (kept === undefined) return;
    kept.console.push(plain(words, 1_000));
    if (kept.console.length > CONSOLE_LINES) kept.console.shift();
  }

  private adopt(contents: WebContents, partition: string): void {
    const id = contents.id;
    this.kept.set(id, { partition, console: [], refs: [], failed: null, before: Promise.resolve(), busy: false, refused: [], pressing: false });
    contents.once("destroyed", () => this.kept.delete(id));
    // Web pages only: no file of this computer, and no other program by its address.
    const guard = (event: { preventDefault: () => void }, url: string, main: boolean) => {
      if (siteOf(url) === null && (main || !/^(about|blob|data):/.test(url))) event.preventDefault();
    };
    contents.on("will-frame-navigate", (event) => guard(event, event.url, event.isMainFrame));
    contents.on("will-redirect", (event) => guard(event, event.url, event.isMainFrame));
    contents.setWindowOpenHandler(({ url }) => {
      if (siteOf(url) !== null) this.says.popup(id, url);
      return { action: "deny" };
    });
    // "Leave this page?" would ask in a dialog of the system: closing or going on is the answer.
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.on("did-start-navigation", (details) => {
      const kept = this.kept.get(id);
      if (!details.isMainFrame || details.isSameDocument || kept === undefined) return;
      Object.assign(kept, { console: [], refs: [], failed: null });
    });
    contents.on("did-fail-load", (_event, code, reason, url, isMainFrame) => {
      const kept = this.kept.get(id);
      if (isMainFrame && code !== -3 && kept !== undefined) kept.failed = { url, code, reason };
    });
    contents.on("console-message", (event) => this.print(id, `${event.level}: ${event.message}${event.sourceId ? ` (${event.sourceId.split("/").pop()}:${event.lineNumber})` : ""}`));
    contents.on("context-menu", (_event, params) => {
      const link = siteOf(params.linkURL) === null ? null : params.linkURL;
      const { canCut, canCopy, canPaste } = params.editFlags;
      const selected = params.selectionText.trim() !== "";
      Menu.buildFromTemplate([
        ...(link === null ? [] : [{ label: "Open Link in New Tab", click: () => this.says.popup(id, link) }, { label: "Copy Link", click: () => clipboard.writeText(link) }, { type: "separator" as const }]),
        ...(params.mediaType === "image" ? [{ label: "Copy Image", click: () => contents.copyImageAt(params.x, params.y) }, { type: "separator" as const }] : []),
        ...(params.isEditable ? [{ label: "Cut", enabled: canCut, click: () => contents.cut() }, { label: "Copy", enabled: canCopy, click: () => contents.copy() }, { label: "Paste", enabled: canPaste, click: () => contents.paste() }, { type: "separator" as const }] : selected ? [{ label: "Copy", click: () => contents.copy() }, { type: "separator" as const }] : []),
        { label: "Back", enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
        { label: "Forward", enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
        { label: "Reload", click: () => contents.reload() },
        { type: "separator" },
        { label: "Inspect", click: () => contents.inspectElement(params.x, params.y) },
      ]).popup();
    });
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || this.kept.get(id)?.pressing === true || !(process.platform === "darwin" ? input.meta : input.control)) return;
      const taken = BROWSER_KEYS.has(input.code) && !input.alt && !input.shift;
      if (taken) event.preventDefault();
      if (!input.isAutoRepeat) this.says.key(id, { key: input.key, code: input.code, meta: input.meta, control: input.control, alt: input.alt, shift: input.shift });
    });
  }

  /** Does one step of the agent in a page of its session's work, never in one of the person's own. */
  async run(room: string, id: number, step: PageStep): Promise<PageAnswer> {
    const contents = webContents.fromId(id);
    const kept = this.kept.get(id);
    if (contents === undefined || contents.isDestroyed() || kept === undefined || kept.partition !== `plural-work-${room}`) return { ok: false, text: "that tab is closed, or it is the person's own", site: null };
    if (step.act === "end") {
      // Taken off the screen, a page whose script runs without an end would go on in its process.
      contents.forcefullyCrashRenderer();
      return { ok: true, text: "", site: null };
    }
    const turn = kept.before.then(async (): Promise<PageAnswer> => {
      if (contents.isDestroyed()) return { ok: false, text: "that tab is closed", site: null };
      kept.busy = true;
      try {
        return await this.step(contents, kept, step);
      } catch (error) {
        if (contents.isDestroyed()) return { ok: false, text: "the page closed itself, and its tab with it", site: null };
        if (error instanceof NoAnswer) return { ok: false, text: error.message, site: siteOf(contents.getURL()), stuck: true };
        return { ok: false, text: `the browser could not do it: ${error instanceof Error ? error.message : String(error)}`, site: siteOf(contents.getURL()) };
      } finally {
        kept.busy = false;
      }
    });
    kept.before = turn;
    return turn;
  }

  private async step(contents: WebContents, kept: Kept, step: PageStep): Promise<PageAnswer> {
    if (contents.isCrashed()) return { ok: false, text: "the page crashed. browser_open starts it anew", site: siteOf(contents.getURL()), stuck: true };
    if (!contents.debugger.isAttached()) {
      contents.debugger.attach("1.3");
      // The page takes text and keeps its menus open while the person's keyboard is elsewhere. That lasts as long as
      // this is attached, so it stays: let go after each step, the page would lose the focus and close what is open.
      await contents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
      await contents.debugger.sendCommand("Page.enable");
      contents.debugger.on("message", (_event, method) => void (method === "Page.fileChooserOpened" && kept.refused.push("asked for a file, and none was given: ask the person to choose it in the tab themselves")));
    }
    const send = <T>(method: string, params: Record<string, unknown> = {}) =>
      Promise.race([contents.debugger.sendCommand(method, params) as Promise<T>, pause(ANSWER_MS).then((): never => { throw new NoAnswer(); })]);
    const evaluate = async <T>(expression: string): Promise<T | null> => {
      // A page that goes away while it is asked answers nothing.
      const reply = await Promise.race([send<{ result: { value?: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }).catch(() => null), pause(4_000).then(() => null)]);
      return reply?.result.value ?? null;
    };
    const settled = async () => {
      const until = Date.now() + LOAD_MS;
      await pause(80);
      do {
        while (contents.isLoadingMainFrame() && Date.now() < until) await pause(80);
        await evaluate(QUIET);
      } while (contents.isLoadingMainFrame() && Date.now() < until);
    };
    const reading = step.act === "page" || step.act === "picture" || step.act === "console";
    const letGo = async () => {
      const said = (await evaluate<string[]>(LET_DIALOGS)) ?? [];
      if (!contents.isDestroyed()) await send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => undefined);
      return [...said, ...kept.refused];
    };
    // Until the server answers, the page that was there is still shown, but it can no longer be asked anything.
    const waiting = async (): Promise<PageAnswer | null> =>
      !contents.isDestroyed() && contents.isLoadingMainFrame() && (await evaluate("1")) === null
        ? { ok: false, text: `the page is still loading: the server has not answered for ${LOAD_MS / 1_000} seconds. See what the server prints, then look again`, site: siteOf(contents.getURL()) }
        : null;
    if (reading) {
      await settled();
      const wait = await waiting();
      if (wait !== null) return wait;
    }
    const before = siteOf(contents.getURL());
    const readable = (site: string | null) => site !== null && (isLocal(site) || site === step.site || step.opened === true || (step.sites ?? []).includes(site));
    let asked: string[] = [];
    let at: { x: number; y: number } | undefined;
    if (!reading) {
      if (before === null || before !== step.site) return { ok: false, text: `the tab shows ${before ?? "no page"} now, not ${step.site ?? "that"}. Look at the page again`, site: before };
      kept.refused = [];
      await evaluate(HOLD_DIALOGS(step.accept === true));
      await send("Page.setInterceptFileChooserDialog", { enabled: true });
      const done = await this.act(contents, kept, step, send);
      if (typeof done === "string") {
        await letGo();
        return { ok: false, text: done, site: before };
      }
      at = done ?? undefined;
      await settled();
      const wait = await waiting();
      if (wait !== null) return { ...wait, at };
      asked = await letGo();
    }
    const url = contents.getURL();
    const site = siteOf(url);
    const more = at === undefined ? {} : { at };
    if (kept.failed !== null) {
      const { code, reason, url: gone } = kept.failed;
      return { ok: false, text: `${gone} did not load: ${reason || code}.${code === -102 && isLocal(siteOf(gone) ?? "") ? " Is the server running on that port?" : ""}`, site: siteOf(gone), ...more };
    }
    if (!readable(site)) return { ok: !reading, text: `The page went on to ${site ?? "an address that is not a web page"}, which you were not let read. Open it with browser_open if you need it.`, site, ...more };
    const title = plain(contents.getTitle());
    const head = [`site: ${site}`, `address: ${url.slice(0, 2_000)}`, ...(title === "" ? [] : [`title: ${title}`]), ...asked.slice(0, 5).map((line) => `the page ${plain(line, 500)}`)].join("\n");
    if (step.act === "console") return { ok: true, text: `${head}\n\n${kept.console.length === 0 ? "(The console is empty.)" : kept.console.join("\n")}`, site };
    if (step.act === "picture") {
      const picture = await this.picture(contents);
      return picture === null ? { ok: false, text: "the page could not be drawn; read its text instead", site } : { ok: true, text: `${head}\n(${picture.width} by ${picture.height} pixels: the x and y of a click are counted in them.)`, site, picture: picture.data };
    }
    const errors = kept.console.filter((line) => /^(error:|request )/.test(line)).length;
    const note = errors === 0 ? "" : `\n${errors} ${errors === 1 ? "error" : "errors"} in the console: see it with browser_look`;
    return { ok: true, text: `${head}${note}\n\n${await this.read(kept, send)}`, site, ...more };
  }

  private async read(kept: Kept, send: <T>(method: string, params?: Record<string, unknown>) => Promise<T>): Promise<string> {
    interface Tree {
      frame: { id: string };
      childFrames?: Tree[];
    }
    const { frameTree } = await send<{ frameTree: Tree }>("Page.getFrameTree");
    const ids: string[] = [];
    const collect = (tree: Tree) => {
      ids.push(tree.frame.id);
      tree.childFrames?.forEach(collect);
    };
    collect(frameTree);
    // A frame of another site is in a process of its own and does not answer here.
    const frames = await Promise.all(ids.slice(0, 20).map((frameId) => send<{ nodes: AXNode[] }>("Accessibility.getFullAXTree", { frameId }).then((tree) => tree.nodes, () => [])));
    const { text, refs } = outline(frames.filter((nodes) => nodes.length > 0));
    kept.refs = refs;
    return text === "" ? "(The page shows no text.)" : text;
  }

  /** Does it while the page is drawn: one that nobody has seen yet takes no key and has no picture. */
  private async awake<T>(contents: WebContents, work: () => Promise<T>): Promise<T> {
    // A window that is hidden or minimized draws nothing until it is told to.
    const window = contents.hostWebContents;
    window?.setBackgroundThrottling(false);
    try {
      const frames = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
      await Promise.race([contents.debugger.sendCommand("Runtime.evaluate", { expression: frames, awaitPromise: true }).catch(() => undefined), pause(1_500)]);
      return await work();
    } finally {
      window?.setBackgroundThrottling(true);
    }
  }

  private async picture(contents: WebContents): Promise<{ data: string; width: number; height: number } | null> {
    const image = await this.awake(contents, () => Promise.race([contents.capturePage(), pause(5_000).then(() => null)]));
    if (image === null || image.isEmpty()) return null;
    // In the page's own pixels, whatever the screen's are, so that a point of the picture is a point of the page.
    const { result } = await contents.debugger.sendCommand("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }) as { result: { value: [number, number] } };
    const [width, height] = result.value;
    const fitted = image.resize({ width, height, quality: "good" });
    return { data: fitted.toJPEG(75).toString("base64"), width, height };
  }

  /** Does it, and answers where; or says in words why not. */
  private async act(contents: WebContents, kept: Kept, step: PageStep, send: <T>(method: string, params?: Record<string, unknown>) => Promise<T>): Promise<{ x: number; y: number } | null | string> {
    const backendNodeId = step.ref == null ? null : (kept.refs[step.ref - 1] ?? null);
    if (step.ref != null && backendNodeId === null) return `there is no [${step.ref}] on the page as you last read it. Look at the page again`;
    const GONE = `[${step.ref}] is not on the page any more. Look at the page again`;
    const place = async (): Promise<{ x: number; y: number } | string> => {
      if (backendNodeId === null) return { x: step.x ?? 0, y: step.y ?? 0 };
      try {
        await send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
        const { quads } = await send<{ quads: number[][] }>("DOM.getContentQuads", { backendNodeId });
        const quad = quads[0];
        if (quad === undefined) return `[${step.ref}] is not shown on the page now`;
        return { x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4, y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4 };
      } catch {
        return GONE;
      }
    };
    const mouse = (type: string, at: { x: number; y: number }, more: Record<string, unknown> = {}) => send("Input.dispatchMouseEvent", { type, ...at, ...more });
    const onNode = async (body: string, args: unknown[] = []): Promise<unknown> => {
      await send("DOM.getDocument", { depth: 0 });
      const { object } = await send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId });
      const { result } = await send<{ result: { value?: unknown } }>("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: body, arguments: args.map((value) => ({ value })), returnByValue: true });
      return result.value;
    };
    switch (step.act) {
      case "click":
      case "hover": {
        const at = await place();
        if (typeof at === "string") return at;
        await mouse("mouseMoved", at);
        if (step.act === "click") {
          const { result } = await send<{ result: { value?: string } }>("Runtime.evaluate", { expression: `(${CLICK})(${at.x}, ${at.y})`, returnByValue: true, userGesture: true });
          if (result.value === "frame") return "that is in a frame of another site, which you cannot use: ask the person to do it in the tab themselves";
          if (result.value === "nothing") return "there is nothing at that point. Look at the page again";
          if (result.value === "select") return "that is a list of the browser's own: use choose with its ref and the text to choose";
        }
        return at;
      }
      case "type": {
        const at = await place();
        if (typeof at === "string") return at;
        const field = await onNode("function () { this.focus(); if (this.isContentEditable) { getSelection().selectAllChildren(this); return true; } if (typeof this.select !== 'function' || this.disabled || this.readOnly) return false; this.select(); return true; }").catch(() => null);
        if (field === null) return GONE;
        if (field !== true) return `[${step.ref}] takes no text`;
        // Dates, colours and the like take a value, not letters.
        const set = await onNode("function (text) { if (!(this instanceof HTMLInputElement) || !['date', 'time', 'month', 'week', 'datetime-local', 'color', 'range'].includes(this.type)) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(this, text); this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true })); return true; }", [step.text ?? ""]);
        if (set === true) return at;
        // Over what is chosen, the way typing does it: the page hears of it, and it can be undone.
        await onNode("function (text) { document.execCommand(text === '' ? 'delete' : 'insertText', false, text); }", [step.text ?? ""]);
        return at;
      }
      case "choose": {
        const chosen = await onNode("function (text) { const wanted = text.trim().toLowerCase(); const list = this instanceof HTMLSelectElement ? this : this.closest('select'); if (!list) return 'no'; const found = [...list.options].find((item) => item.label.trim().toLowerCase() === wanted || item.value === text); if (!found) return 'none'; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(list, found.value); list.dispatchEvent(new Event('input', { bubbles: true })); list.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; }", [step.text ?? ""]).catch(() => null);
        if (chosen === null) return GONE;
        if (chosen === "no") return `[${step.ref}] is not a list of the browser's own: click it, then click what to choose`;
        if (chosen === "none") return `the list has no “${step.text}”`;
        const at = await place();
        return typeof at === "string" ? null : at;
      }
      case "press": {
        const press = keyPress(step.text ?? "");
        if (press === null) return `“${step.text}” is not a key`;
        await this.press(contents, kept, press, send);
        return null;
      }
      case "scroll": {
        if (backendNodeId !== null) {
          const at = await place();
          return typeof at === "string" ? at : null;
        }
        const way = (step.text ?? "down").toLowerCase();
        const moves: Record<string, string> = { down: "scrollBy(0, innerHeight * 0.8)", up: "scrollBy(0, -innerHeight * 0.8)", top: "scrollTo(0, 0)", bottom: "scrollTo(0, document.documentElement.scrollHeight)" };
        const move = moves[way];
        if (move === undefined) return "scroll goes down, up, top or bottom";
        await send("Runtime.evaluate", { expression: move });
        return null;
      }
      case "back":
        if (!contents.navigationHistory.canGoBack()) return "there is no page to go back to";
        contents.navigationHistory.goBack();
        return null;
      default:
        return `a page cannot ${step.act}`;
    }
  }

  /** Presses a key in the page itself. The debugger's own way is of no use here: it gives the key to whatever has the
   * keyboard in the app, which may be the message the person is writing. */
  private async press(contents: WebContents, kept: Kept, press: KeyPress, send: <T>(method: string, params?: Record<string, unknown>) => Promise<T>): Promise<void> {
    const { key, code, native, text, modifiers } = press;
    if (modifiers.some((modifier) => modifier !== "shift")) {
      // A shortcut the page does not take would go on to the app's menu, and ⌘W there closes the window: it is told to
      // the page alone. Copying and pasting stay out, for the clipboard is the person's.
      const init = { key, code, bubbles: true, cancelable: true, composed: true, altKey: modifiers.includes("alt"), ctrlKey: modifiers.includes("control"), metaKey: modifiers.includes("meta"), shiftKey: modifiers.includes("shift") };
      const does = init.altKey ? undefined : { KeyA: "selectAll", KeyZ: init.shiftKey ? "redo" : "undo", KeyY: "redo" }[code];
      const { result } = await send<{ result: { objectId?: string } }>("Runtime.evaluate", { expression: "document.activeElement ?? document.body" });
      const functionDeclaration = "function (init, does) { const free = this.dispatchEvent(new KeyboardEvent('keydown', init)); if (free && does) document.execCommand(does); this.dispatchEvent(new KeyboardEvent('keyup', init)); }";
      if (result.objectId !== undefined) await send("Runtime.callFunctionOn", { objectId: result.objectId, functionDeclaration, arguments: [{ value: init }, { value: does ?? null }] });
      return;
    }
    await this.awake(contents, async () => {
      kept.pressing = true;
      contents.sendInputEvent({ type: "keyDown", keyCode: native, modifiers });
      if (text !== undefined) contents.sendInputEvent({ type: "char", keyCode: text, modifiers });
      contents.sendInputEvent({ type: "keyUp", keyCode: native, modifiers });
      kept.pressing = false;
      // The page has the key before it may go back to sleep.
      await pause(60);
    });
  }
}

/** What Chrome of the same version says of itself. */
function browserAgent(): string {
  const system = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions["chrome"]?.split(".")[0] ?? "140"}.0.0.0 Safari/537.36`;
}
