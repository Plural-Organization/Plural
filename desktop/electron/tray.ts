// The menu bar icon: how many things wait for the person, each answerable from its menu. The page
// works out what waits (app/src/state/mission.ts) and sends it here already in the person's language.
import { Menu, nativeImage, Tray, type NativeImage } from "electron";
import { LOGO_ROWS } from "../../app/src/lib/logo-grid";

export interface TrayItem {
  room: string;
  id: string;
  kind: "approval" | "question" | "join";
  label: string;
  /** The approval opens a folder: allowing it means read access. */
  folder: boolean;
  /** The label holds all that the approval's own card says: only then it can be allowed from the menu. */
  whole: boolean;
}

export interface TrayPayload {
  items: TrayItem[];
  strings: {
    allow: string;
    allowRead: string;
    reject: string;
    open: string;
    openPlural: string;
    mission: string;
    quick: string;
    nothing: string;
    waiting: string;
    quit: string;
  };
}

export type TrayAction = { action: "allow" | "allow-read" | "reject" | "open"; room: string; id: string } | { action: "mission" | "quick" };

/** Plural's pixel logo as a black-and-alpha template image, at 1x and 2x. */
function logoImage(points: number): NativeImage {
  const image = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const size = points * scale;
    const columns = Math.max(...LOGO_ROWS.map((row) => row.length));
    const rows = LOGO_ROWS.length;
    const fit = size / Math.max(columns, rows);
    const offsetX = (size - columns * fit) / 2;
    const offsetY = (size - rows * fit) / 2;
    const bitmap = Buffer.alloc(size * size * 4);
    const samples = 4;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let hits = 0;
        for (let sy = 0; sy < samples; sy++) {
          for (let sx = 0; sx < samples; sx++) {
            const gx = Math.floor((x + (sx + 0.5) / samples - offsetX) / fit);
            const gy = Math.floor((y + (sy + 0.5) / samples - offsetY) / fit);
            if (LOGO_ROWS[gy]?.[gx] === "#") hits++;
          }
        }
        // Black with the coverage as alpha; the byte order of the colour does not matter for black.
        bitmap[(y * size + x) * 4 + 3] = Math.round((hits / (samples * samples)) * 255);
      }
    }
    image.addRepresentation({ scaleFactor: scale, width: size, height: size, buffer: nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: scale }).toPNG() });
  }
  image.setTemplateImage(true);
  return image;
}

export class PluralTray {
  private readonly tray: Tray;
  private payload: TrayPayload | null = null;
  private quickKeys: string | null = null;
  private missionKeys: string | null = null;

  constructor(
    private readonly onAction: (action: TrayAction) => void,
    private readonly onShow: () => void,
    private readonly onQuit: () => void,
  ) {
    this.tray = new Tray(logoImage(18));
    this.tray.setToolTip("Plural");
    this.render();
  }

  /** The accelerators its menu shows. */
  setKeys(quick: string | null, mission: string | null): void {
    this.quickKeys = quick;
    this.missionKeys = mission;
    this.render();
  }

  update(payload: TrayPayload): void {
    this.payload = payload;
    this.render();
  }

  destroy(): void {
    this.tray.destroy();
  }

  private render(): void {
    const payload = this.payload;
    const items = payload?.items ?? [];
    const s = payload?.strings;
    this.tray.setTitle(items.length > 0 ? String(items.length) : "", { fontType: "monospacedDigit" });
    this.tray.setToolTip(items.length > 0 && s ? `Plural · ${s.waiting}` : "Plural");
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (s && items.length > 0) {
      template.push({ label: s.waiting, enabled: false });
      for (const item of items.slice(0, 12)) {
        const cut = item.label.length > 72;
        const label = cut ? `${item.label.slice(0, 71)}…` : item.label;
        if (item.kind === "approval" && (cut || !item.whole)) {
          // Nobody approves what they cannot read: the session shows the whole request.
          template.push({ label, submenu: [{ label: s.open, click: () => this.onAction({ action: "open", room: item.room, id: item.id }) }, { label: s.reject, click: () => this.onAction({ action: "reject", room: item.room, id: item.id }) }] });
        } else if (item.kind === "approval") {
          template.push({
            label,
            submenu: [
              { label: item.folder ? s.allowRead : s.allow, click: () => this.onAction({ action: item.folder ? "allow-read" : "allow", room: item.room, id: item.id }) },
              { label: s.reject, click: () => this.onAction({ action: "reject", room: item.room, id: item.id }) },
              { type: "separator" },
              { label: s.open, click: () => this.onAction({ action: "open", room: item.room, id: item.id }) },
            ],
          });
        } else {
          template.push({ label, click: () => this.onAction({ action: "open", room: item.room, id: item.id }) });
        }
      }
      template.push({ type: "separator" });
    } else if (s) {
      template.push({ label: s.nothing, enabled: false }, { type: "separator" });
    }
    template.push(
      { label: s?.openPlural ?? "Open Plural", click: this.onShow },
      { label: s?.mission ?? "Mission control", ...(this.missionKeys ? { accelerator: this.missionKeys, registerAccelerator: false } : {}), click: () => this.onAction({ action: "mission" }) },
      { label: s?.quick ?? "Quick prompt", ...(this.quickKeys ? { accelerator: this.quickKeys, registerAccelerator: false } : {}), click: () => this.onAction({ action: "quick" }) },
      { type: "separator" },
      { label: s?.quit ?? "Quit Plural", click: this.onQuit },
    );
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }
}
