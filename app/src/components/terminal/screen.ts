// One terminal drawn by xterm.js. It outlives the card: hidden, it keeps what it shows and gets nothing new, and
// shown again it asks for what it missed. So a session in the background costs nothing, whatever runs in it.
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { pressed } from "~/lib/shortcuts";
import { newPart, serverIn, type Server } from "~/lib/terminalText";
import { shell, type TerminalEvent } from "~/platform";
import { onTerminalEvent } from "~/session/terminals";
import { shortcuts } from "~/state/shortcuts";

// The background is clear, but xterm paints it solid under an underlined word: so it has the card's own colour.
const DARK: ITheme = {
  background: "#0a0c1200",
  foreground: "#dcdce2",
  cursor: "#e4e4e7",
  cursorAccent: "#0a0c12",
  selectionBackground: "#4c6fd455",
  black: "#3a3a42",
  red: "#ff6568",
  green: "#34d399",
  yellow: "#f5c95c",
  blue: "#7aa2ff",
  magenta: "#c4a7ff",
  cyan: "#67e3f9",
  white: "#d4d4d8",
  brightBlack: "#85858f",
  brightRed: "#ff9294",
  brightGreen: "#6ee7b7",
  brightYellow: "#fde08a",
  brightBlue: "#a3bfff",
  brightMagenta: "#dac8ff",
  brightCyan: "#a5f0fc",
  brightWhite: "#ffffff",
};
const LIGHT: ITheme = {
  background: "#ffffff00",
  foreground: "#27272a",
  cursor: "#27272a",
  cursorAccent: "#ffffff",
  selectionBackground: "#2f62f033",
  black: "#27272a",
  red: "#c02626",
  green: "#137a3a",
  yellow: "#94610a",
  blue: "#2456d6",
  magenta: "#7c3aed",
  cyan: "#0b7285",
  white: "#71717a",
  brightBlack: "#6b6b75",
  brightRed: "#dc2626",
  brightGreen: "#15803d",
  brightYellow: "#a16207",
  brightBlue: "#2f62f0",
  brightMagenta: "#8b5cf6",
  brightCyan: "#0e7490",
  brightWhite: "#3f3f46",
};

// The symbols a decorated prompt uses come from the person's own fonts, when they have one of these.
const FONT = '"Geist Mono", "MesloLGS NF", "JetBrainsMono Nerd Font", "Hack Nerd Font", "Symbols Nerd Font Mono", ui-monospace, Menlo, Consolas, "Liberation Mono", monospace';
// Drawn by the graphics card a column is a whole number of the screen's dots, rounded down: on a sharp screen 13 is
// as wide as 12.5 was, with larger letters.
const FONT_SIZE = 13;
const MAC = /Mac/.test(navigator.platform);
/** Dragging an edge resizes many times a second: the program hears of the size it ends at. */
const RESIZE_MS = 60;
const TAIL = 300;

/** The font is measured once, when a terminal opens, so it has to be there: with its Cyrillic too. */
let fonts: Promise<unknown> | null = null;
export function fontsReady(): Promise<unknown> {
  return (fonts ??= Promise.all([document.fonts.load(`${FONT_SIZE}px "Geist Mono"`, "aя"), document.fonts.load(`500 ${FONT_SIZE}px "Geist Mono"`, "aя")]).catch(() => undefined));
}

/** Only a web page is opened, in the person's browser: output can hold any address, and it is not theirs. */
function follow(address: string): void {
  if (/^https?:\/\//i.test(address)) window.open(address, "_blank", "noopener,noreferrer");
}

export interface Selection {
  text: string;
  /** Where the selection ends, from the top of the terminal in pixels. */
  bottom: number;
}

export class Screen {
  readonly host = document.createElement("div");
  onServer: (server: Server | null) => void = () => undefined;
  onSelection: (selection: Selection | null) => void = () => undefined;
  server: Server | null = null;

  private readonly terminal: Terminal;
  private readonly fit = new FitAddon();
  private webgl: WebglAddon | null = null;
  private id: string | null = null;
  /** Typed while the shell was still starting. */
  private early = "";
  private have = 0;
  /** Old output is written again: the answers it asks for were given long ago, and would land in the prompt. */
  private replaying = 0;
  private shown = false;
  private attaching = 0;
  private waiting: (TerminalEvent & { type: "data" })[] = [];
  private tail = "";
  private pointer = false;
  private fitting: ReturnType<typeof setTimeout> | null = null;
  private readonly observer = new ResizeObserver(() => {
    if (this.fitting !== null) clearTimeout(this.fitting);
    this.fitting = setTimeout(() => this.measure(), RESIZE_MS);
  });
  private readonly unlisten: () => void;

  constructor(dark: boolean) {
    this.host.className = "absolute inset-0 overflow-hidden";
    this.terminal = new Terminal({
      allowProposedApi: true,
      allowTransparency: true,
      cursorBlink: true,
      fontFamily: FONT,
      fontSize: FONT_SIZE,
      lineHeight: 1.25,
      fontWeightBold: 500,
      scrollback: 5000,
      macOptionClickForcesSelection: true,
      linkHandler: { activate: (_event, address) => follow(address) },
      ...looks(dark),
    });
    this.terminal.loadAddon(this.fit);
    this.terminal.loadAddon(new Unicode11Addon());
    this.terminal.unicode.activeVersion = "11";
    this.terminal.loadAddon(new WebLinksAddon((_event, address) => follow(address)));
    this.terminal.attachCustomKeyEventHandler((event) => this.key(event));
    this.terminal.onData((data) => {
      if (this.id === null) this.early += data;
      else if (this.replaying === 0) shell().terminalWrite(this.id, data);
    });
    this.terminal.onSelectionChange(() => this.selected());
    this.terminal.onScroll(() => this.selected());
    this.host.addEventListener("pointerdown", this.down);
    window.addEventListener("pointerup", this.up);
    this.unlisten = onTerminalEvent((event) => {
      if (event.id !== this.id) return;
      if (event.type === "data") this.receive(event);
      // What served that address has ended.
      else if (event.type === "exit" || (event.type === "title" && !event.busy)) this.found(null);
    });
  }

  private readonly down = () => {
    this.pointer = true;
    this.onSelection(null);
  };
  private readonly up = () => {
    if (!this.pointer) return;
    this.pointer = false;
    // After xterm's own handler has finished the selection.
    setTimeout(() => this.selected());
  };

  /** Puts it on screen, at the size of its place. */
  show(place: HTMLElement): void {
    if (this.shown && this.host.parentElement === place) return;
    place.append(this.host);
    this.shown = true;
    if (this.terminal.element === undefined) this.terminal.open(this.host);
    // The page can hold few of these at once, so only what is on screen has one. Without it xterm draws with elements.
    try {
      this.webgl = new WebglAddon();
      this.webgl.onContextLoss(() => this.dropWebgl());
      this.terminal.loadAddon(this.webgl);
    } catch {
      this.webgl = null;
    }
    this.measure();
    this.observer.observe(this.host);
    if (this.id !== null) void this.attach();
  }

  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.observer.disconnect();
    if (this.fitting !== null) clearTimeout(this.fitting);
    this.dropWebgl();
    this.host.remove();
    if (this.id !== null) shell().terminalDetach(this.id);
  }

  /** The shell it shows. `fresh`: it starts now, and what it asks the terminal is answered. */
  bind(id: string, fresh: boolean): void {
    this.id = id;
    if (!fresh) this.replaying = 1;
    if (this.early !== "") shell().terminalWrite(id, this.early);
    this.early = "";
    if (this.shown) void this.attach();
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.terminal.cols, rows: this.terminal.rows };
  }

  focus(): void {
    this.terminal.focus();
  }

  look(dark: boolean): void {
    Object.assign(this.terminal.options, looks(dark));
  }

  clearSelection(): void {
    this.terminal.clearSelection();
  }

  dispose(): void {
    this.hide();
    this.unlisten();
    window.removeEventListener("pointerup", this.up);
    this.terminal.dispose();
  }

  private dropWebgl(): void {
    this.webgl?.dispose();
    this.webgl = null;
  }

  private measure(): void {
    this.fitting = null;
    // Under a hidden parent there is no size to have.
    if (!this.shown || this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
    this.fit.fit();
    if (this.id !== null) shell().terminalResize(this.id, this.terminal.cols, this.terminal.rows);
  }

  private async attach(): Promise<void> {
    const id = this.id!;
    this.attaching += 1;
    const now = await shell().terminalAttach(id).catch(() => null);
    this.attaching -= 1;
    if (now !== null) {
      const part = newPart(this.have, now);
      const missed = part === null;
      const old = this.replaying > 0;
      // Some of it is lost for good: end a half-read code and a colour, and go on from what there is.
      const text = missed ? (this.have === 0 ? now.text : `\u0018\u001b[0m\r\n${now.text}`) : part;
      if (missed && !old) this.replaying += 1;
      this.have = now.end;
      // Old output can name a server that has ended since.
      if (now.busy) this.scan(text);
      this.terminal.write(text, () => {
        if (old || missed) this.replaying -= 1;
      });
      shell().terminalResize(id, this.terminal.cols, this.terminal.rows);
    }
    if (this.attaching > 0) return;
    const waiting = this.waiting;
    this.waiting = [];
    for (const event of waiting) this.receive(event);
  }

  private receive(event: TerminalEvent & { type: "data" }): void {
    if (this.attaching > 0) {
      this.waiting.push(event);
      return;
    }
    const part = newPart(this.have, event);
    const { length } = event.text;
    if (part === null) {
      if (this.shown) void this.attach();
      return;
    }
    this.have = Math.max(this.have, event.end);
    this.scan(part);
    this.terminal.write(part, () => shell().terminalSeen(event.id, length));
  }

  private scan(text: string): void {
    const around = this.tail + text;
    this.tail = around.slice(-TAIL);
    const server = serverIn(around);
    if (server !== null) this.found(server);
  }

  private found(server: Server | null): void {
    if (server === null) this.tail = "";
    if (server?.port === this.server?.port && server?.path === this.server?.path) return;
    this.server = server;
    this.onServer(server);
  }

  private selected(): void {
    if (this.pointer) return;
    const range = this.terminal.getSelectionPosition();
    const text = range === undefined ? "" : this.terminal.getSelection();
    if (range === undefined || text.trim() === "") {
      this.onSelection(null);
      return;
    }
    const line = (this.host.querySelector(".xterm-screen")?.clientHeight ?? 0) / this.terminal.rows;
    this.onSelection({ text, bottom: (range.end.y + 1 - this.terminal.buffer.active.viewportY) * line });
  }

  /** False leaves the key to the app or the browser. */
  private key(event: KeyboardEvent): boolean {
    // The card's own key, and moving through the rooms opened last.
    if (pressed(event, MAC) === shortcuts().terminal || (event.ctrlKey && !event.metaKey && event.key === "Tab")) return false;
    if (MAC) return true;
    // Elsewhere Ctrl is both the shell's and the clipboard's: with something selected Ctrl+C copies it.
    if (!event.ctrlKey || event.altKey || event.metaKey) return true;
    if (event.code === "KeyV") return false;
    if (event.code === "KeyC" && (event.shiftKey || this.terminal.hasSelection())) {
      if (event.type === "keydown" && this.terminal.hasSelection()) {
        void shell().copy(this.terminal.getSelection());
        this.terminal.clearSelection();
      }
      event.preventDefault();
      return false;
    }
    return true;
  }
}

function looks(dark: boolean): { theme: ITheme; minimumContrastRatio: number } {
  return { theme: dark ? DARK : LIGHT, minimumContrastRatio: dark ? 1 : 4.5 };
}

const screens = new Map<string, Screen>();

onTerminalEvent((event) => {
  if (event.type !== "closed") return;
  screens.get(event.id)?.dispose();
  screens.delete(event.id);
});

/** The screen of a terminal that is known: the one it has, else a new one that shows what was written so far. */
export function screenOf(id: string, dark: boolean): Screen {
  let screen = screens.get(id);
  if (screen === undefined) {
    screen = new Screen(dark);
    screen.bind(id, false);
    screens.set(id, screen);
  }
  return screen;
}

export function keepScreen(id: string, screen: Screen): void {
  screen.bind(id, true);
  screens.set(id, screen);
}

export function hideOthers(place: HTMLElement, shown: Screen | null): void {
  for (const screen of screens.values()) if (screen !== shown && screen.host.parentElement === place) screen.hide();
}
