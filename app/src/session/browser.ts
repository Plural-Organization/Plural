// The tabs of the built-in browser, by session (ADR 0065). They belong to a session, not to its view: hidden or put
// behind another session, they go on. The pages themselves are drawn by components/browser/BrowserLayer.tsx, which
// tells here how each one is; what the agent asks to do in one is passed on from here.
import { isLoopbackHost, parsePreviewInput, type BrowserAsked, type CommandOf } from "@plural/client";
import { useSyncExternalStore } from "react";
import { shell, type BrowserSaid, type BrowserStepDone } from "~/platform";

export type Device = "phone" | "tablet" | "desktop";
/** Whose sign-ins a page has: the person's own, or none but what was entered in this session's work. */
export type Jar = "own" | "work";

export interface WebTab {
  id: number;
  jar: Jar;
  /** Grows when the page has to be made anew: with another jar, or after its process is gone. */
  made: number;
  /** What it was made to load; empty for a new tab, which has no page yet. */
  src: string;
  url: string;
  /** The address its title and icon are of; empty until the page is there. */
  shown: string;
  title: string;
  icon: string | null;
  loading: boolean;
  back: boolean;
  forward: boolean;
  /** Its scripts run without an end: it is not loaded again, but made anew. */
  stuck: boolean;
  /** Chromium's number for why the page did not load. */
  failed: number | null;
  device: Device;
  /** The agent is doing something in it. */
  busy: boolean;
  /** Drawn although nobody sees it, while the agent works in it. */
  awake: boolean;
  /** Where the agent pressed last; `key` tells two presses in one place apart. */
  touch: { x: number; y: number; key: number } | null;
}

export type Picked = number | "shared" | null;

export interface RoomTabs {
  tabs: WebTab[];
  picked: Picked;
}

export const TABS_MAX = 20;
const NONE: RoomTabs = { tabs: [], picked: null };
const rooms = new Map<string, RoomTabs>();
const listeners = new Set<() => void>();
const numbers = new Map<string, number>();
/** The tab the agent used last, by session. */
const lasts = new Map<string, number>();
let version = 0;

/** The element of a page, as much of Electron's `<webview>` as is used. */
export interface View extends HTMLElement {
  loadURL(url: string): Promise<void>;
  reload(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getWebContentsId(): number;
  openDevTools(): void;
}
const views = new Map<string, { view: View; contents: number }>();
const keyOf = (room: string, id: number) => `${room}/${id}`;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function change(room: string, next: RoomTabs): void {
  rooms.set(room, next);
  version += 1;
  listeners.forEach((listener) => listener());
}

export const tabsOf = (room: string | null): RoomTabs => (room === null ? NONE : (rooms.get(room) ?? NONE));
export const useBrowserTabs = (room: string | null): RoomTabs => useSyncExternalStore(subscribe, () => tabsOf(room));
/** Every session's tabs, for what draws them all. */
export function useAllTabs(): [string, RoomTabs][] {
  useSyncExternalStore(subscribe, () => version);
  return [...rooms];
}

export function updateTab(room: string, id: number, part: Partial<WebTab>): void {
  const now = tabsOf(room);
  if (now.tabs.some((tab) => tab.id === id)) change(room, { ...now, tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, ...part } : tab)) });
}

export const isLocal = (url: string): boolean => {
  try {
    return isLoopbackHost(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** What was typed in the address field, as an address: a port, an address, or words to search for; null for none. */
export function addressOf(text: string): string | null {
  const value = text.trim();
  if (value === "") return null;
  const search = () => `https://www.google.com/search?q=${encodeURIComponent(value)}`;
  const scheme = /^https?:\/\//i.test(value);
  // The preview asks for http here, as it serves the page to others; a browser opens either.
  if (/^https:\/\//i.test(value) && isLocal(value)) return new URL(value).toString();
  const parsed = parsePreviewInput(value);
  if (!parsed.ok) return parsed.reason === "host" && !scheme ? search() : null;
  const url = parsed.command.url ?? `http://localhost:${parsed.command.port}/`;
  // One word is not a site: "react" is searched for, as in any browser.
  if (!scheme && parsed.external && !/[.:/]/.test(value)) return search();
  return url;
}

/** This computer's pages are the session's work, which the agent may use; a site a person opens is their own. */
const jarOf = (url: string): Jar => (isLocal(url) ? "work" : "own");

function made(id: number, jar: Jar, url: string): WebTab {
  return { id, jar, made: 0, src: url, url, shown: "", title: "", icon: null, loading: url !== "", back: false, forward: false, stuck: false, failed: null, device: "desktop", busy: false, awake: false, touch: null };
}

/** Opens a tab, empty without an address, and picks it; null when there are as many as fit. */
export function openWebTab(room: string, url = "", { jar = jarOf(url), pick = true, after }: { jar?: Jar; pick?: boolean; after?: number } = {}): number | null {
  const now = tabsOf(room);
  if (now.tabs.length >= TABS_MAX) return null;
  const id = (numbers.get(room) ?? 0) + 1;
  numbers.set(room, id);
  const at = after === undefined ? -1 : now.tabs.findIndex((tab) => tab.id === after);
  const tabs = [...now.tabs];
  tabs.splice(at === -1 ? tabs.length : at + 1, 0, made(id, jar, url));
  change(room, { tabs, picked: pick ? id : now.picked });
  return id;
}

export function closeWebTab(room: string, id: number): void {
  const now = tabsOf(room);
  const at = now.tabs.findIndex((tab) => tab.id === id);
  if (at === -1) return;
  const tabs = now.tabs.filter((tab) => tab.id !== id);
  if (lasts.get(room) === id) lasts.delete(room);
  change(room, { tabs, picked: now.picked === id ? ((tabs[at] ?? tabs.at(-1))?.id ?? null) : now.picked });
}

export function pickWebTab(room: string, picked: Picked): void {
  change(room, { ...tabsOf(room), picked });
}

/** Goes to an address in a tab. A page of the other jar is made anew, so that no sign-in goes along. */
export function goTo(room: string, id: number, url: string, jar: Jar = jarOf(url)): void {
  const tab = tabsOf(room).tabs.find((item) => item.id === id);
  if (tab === undefined) return;
  const kept = views.get(keyOf(room, id));
  if (tab.src === "" || tab.jar !== jar || kept === undefined || tab.stuck) {
    if (tab.stuck && kept !== undefined) void shell().browserRun(room, kept.contents, { act: "end" }).catch(() => undefined);
    updateTab(room, id, { ...made(id, jar, url), made: tab.made + 1, device: tab.device });
    return;
  }
  updateTab(room, id, { url, failed: null, loading: true });
  // It answers with an error when the page does not load, which `did-fail-load` tells better.
  void kept.view.loadURL(url).catch(() => undefined);
}

export const viewOf = (room: string, id: number): View | null => views.get(keyOf(room, id))?.view ?? null;

/** The page is there, or gone. */
export function keepView(room: string, id: number, view: View | null, contents = 0): void {
  if (view === null) views.delete(keyOf(room, id));
  else views.set(keyOf(room, id), { view, contents });
}

export function reloadTab(room: string, id: number): void {
  const tab = tabsOf(room).tabs.find((item) => item.id === id);
  const view = viewOf(room, id);
  if (tab === undefined || tab.src === "") return;
  if (view === null || tab.failed !== null || tab.stuck) goTo(room, id, tab.url, tab.jar);
  else view.reload();
}

/** Ends the tabs of a session that is over. */
export function dropTabs(room: string): void {
  if (!rooms.has(room)) return;
  rooms.delete(room);
  numbers.delete(room);
  lasts.delete(room);
  turns.delete(room);
  shell().browserForget(room);
  version += 1;
  listeners.forEach((listener) => listener());
}

/** What a page or the keys in it ask of the browser. Answers the session it was in. */
export function heardFromPage(said: BrowserSaid): { room: string; id: number } | null {
  for (const [key, { contents }] of views) {
    if (contents !== said.contents) continue;
    const at = key.lastIndexOf("/");
    const room = key.slice(0, at);
    const id = Number(key.slice(at + 1));
    // A page the person signed in to opens its windows with the same sign-ins, and one of the work with its own.
    if (said.type === "popup") openWebTab(room, said.url, { jar: tabsOf(room).tabs.find((tab) => tab.id === id)?.jar ?? "own", after: id });
    return { room, id };
  }
  return null;
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function attached(room: string, id: number): Promise<number | null> {
  for (let waited = 0; waited < 5_000; waited += 40) {
    const kept = views.get(keyOf(room, id));
    if (kept !== undefined) return kept.contents;
    await pause(40);
  }
  return null;
}

type Answer = Omit<CommandOf<"browser.answer">, "type" | "ask_id">;
const refused = (text: string, tab: number | null = null): Answer => ({ ok: false, text, tab, site: null, picture_b64: null });

/** Does what the agent asks in a page of this session's work; `show` brings the browser in sight when a page opens. */
export function answerAsk(room: string, ask: BrowserAsked, show: () => void): Promise<Answer> {
  // One after another: a model asks for a picture and the console at once, and a click may change what the next one sees.
  const turn = (turns.get(room) ?? Promise.resolve()).then(() => answered(room, ask, show));
  turns.set(room, turn.catch(() => undefined));
  return turn;
}
const turns = new Map<string, Promise<unknown>>();

async function answered(room: string, ask: BrowserAsked, show: () => void): Promise<Answer> {
  const work = tabsOf(room).tabs.filter((tab) => tab.jar === "work" && tab.src !== "");
  if (ask.act === "tabs") return { ok: true, text: work.length === 0 ? "You have no tabs open." : work.map((tab) => `tab ${tab.id}: ${tab.url}${tab.title === "" ? "" : ` (${tab.title.slice(0, 100)})`}`).join("\n"), tab: null, site: null, picture_b64: null };
  const wanted = ask.tab ?? lasts.get(room) ?? work.at(-1)?.id;
  const found = work.find((tab) => tab.id === wanted);
  if (found === undefined && ask.tab != null) return refused(`you have no tab ${ask.tab}. The person's own tabs are not yours to use`);
  if (found === undefined && ask.act !== "open") return refused("you have no page open: open one with browser_open");
  let id: number;
  if (ask.act === "open") {
    const url = ask.url ?? "";
    if (found === undefined || ask.new_tab === true) {
      const opened = openWebTab(room, url, { jar: "work" });
      if (opened === null) return refused(`there are ${TABS_MAX} tabs open, which is as many as fit: close one first`);
      id = opened;
      show();
    } else {
      id = found.id;
      goTo(room, id, url, "work");
      if (found.stuck) views.delete(keyOf(room, id));
      pickWebTab(room, id);
      show();
      // The page that was there answers until the new one starts to load.
      await pause(150);
    }
  } else id = found!.id;
  lasts.set(room, id);
  if (ask.act === "close") {
    closeWebTab(room, id);
    return { ok: true, text: `tab ${id} is closed`, tab: null, site: null, picture_b64: null };
  }
  if (ask.act === "resize") {
    const device = ask.text?.trim().toLowerCase();
    if (device !== "phone" && device !== "tablet" && device !== "desktop") return refused("a page is made as wide as a phone, a tablet or a desktop", id);
    updateTab(room, id, { device });
    await pause(200);
  }
  updateTab(room, id, { busy: true, awake: true });
  let done: BrowserStepDone;
  try {
    const contents = await attached(room, id);
    if (contents === null) return refused("the page did not start. Try again", id);
    const act = ask.act === "open" || ask.act === "resize" ? "page" : ask.act;
    const sites = [...(ask.sites ?? []), ...(ask.site ? [ask.site] : [])];
    done = await shell().browserRun(room, contents, { act, ref: ask.ref, x: ask.x, y: ask.y, text: ask.text, accept: ask.accept, site: ask.site, sites, opened: ask.act === "open" && !isLocal(ask.url ?? "") });
  } catch (error) {
    return refused(error instanceof Error ? error.message : String(error), id);
  } finally {
    updateTab(room, id, { busy: false, awake: false });
  }
  updateTab(room, id, { stuck: done.stuck === true });
  if (done.at !== undefined) updateTab(room, id, { touch: { ...done.at, key: Date.now() } });
  return { ok: done.ok, text: `tab ${id}\n${done.text}`, tab: id, site: done.site, picture_b64: done.picture ?? null };
}

// The session whose browser is in sight: its picked page is drawn over the place kept for it, the others wait.
let inSight: string | null = null;
export function sightOf(room: string, seen: boolean): void {
  const next = seen ? room : inSight === room ? null : inSight;
  if (next === inSight) return;
  inSight = next;
  version += 1;
  listeners.forEach((listener) => listener());
}
export const useInSight = (): string | null => useSyncExternalStore(subscribe, () => inSight);
/** The name of the place a page is drawn over, for the style sheet. */
export const PLACE = "--plural-browser-page";
/** Keys pressed while a page had them: a "press" with the session, the tab and the keys. */
export const PRESSES = new EventTarget();
