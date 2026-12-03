// The shared board in the desktop app, ported from the web client (web/src/components/Board.tsx):
// the same drawing, camera and sync logic, styled with the app's own tokens.
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type PointerEvent } from "react";
import {
  boardImage,
  bounds,
  COLORS,
  drawLine,
  eraserWidth,
  hasCorners,
  picks,
  REACH,
  rounded,
  sameLine,
  shifted,
  textSize,
  thin,
  TOOLS,
  WIDTHS,
  type Line,
  type Pictures,
  type Tool,
  inkOn,
  PAPER,
  type Paper,
  type BoardCursor,
  type BoardStroke,
  type Command,
} from "@plural/client";
import { colorFor } from "~/lib/colors";
import { Popover } from "@base-ui/react/popover";
import { BrushCleaningIcon, ChevronDownIcon, MinusIcon, PlusIcon, SendIcon, Undo2Icon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { isDark, useAppearance } from "~/state/appearance";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuShortcut, MenuTrigger } from "../ui/menu";
import { Tip } from "../ui/tip";

// The relay lets a guest send 20 messages a second, so the cursor goes out at most 10 times.
const CURSOR_MS = 100;
// A point closer than this to the last one, in board widths, adds nothing but bytes.
const MIN_STEP = 0.0015;
// A shape smaller than this is a slip of the mouse, not a shape.
const MIN_SHAPE = 0.01;
// A stroke or a move the host has not confirmed by then was refused or changed on the way.
const PENDING_MS = 6000;
// Deleting sends one mark at a time, spaced under the relay's rate limit.
const DELETE_MS = 110;
// How close to a mark or a handle a click counts, in pixels.
const REACH_PX = 8;
// A new picture takes this share of the board's width.
const PICTURE_WIDTH = 0.4;
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
// The camera zooms from a tenth to four times the panel's width per board width.
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.25;
// The dot grid keeps its dots at least this far apart on screen, in pixels, at any zoom.
const GRID_PX = 16;

const ICONS: Record<Tool, string> = {
  select: "M5 3l14 8-6 2-3 6L5 3z",
  pen: "M4 20l4-1L19 8l-3-3L5 16l-1 4z",
  line: "M5 19L19 5",
  arrow: "M5 19L19 5M19 5h-7M19 5v7",
  rect: "M4 6h16v12H4z",
  ellipse: "M12 5c4.4 0 8 3.1 8 7s-3.6 7-8 7-8-3.1-8-7 3.6-7 8-7z",
  text: "M5 6V5h14v1M12 5v14M9 19h6",
  eraser: "M16 3l5 5-10 10H6l-3-3L16 3zM6 18h14",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
};
const TOOL_KEYS: Partial<Record<Tool, string>> = {};

function ToolIcon({ path }: { path: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d={path} />
    </svg>
  );
}

/** The pen's color and width: inline on a wide toolbar, in a popover on a narrow one. */
function PenStyle({ color, width, paper, onColor, onWidth }: { color: string; width: number; paper: Paper; onColor: (value: string) => void; onWidth: (value: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-1" role="radiogroup" aria-label={t("Pen color")}>
        {COLORS.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={value === color}
            aria-label={value}
            className={cn("size-4.5 shrink-0 rounded-full border-2 border-transparent p-0 shadow-[inset_0_0_0_2px_var(--background)] transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none", value === color && "border-foreground")}
            style={{ background: inkOn(value, paper) }}
            onClick={() => onColor(value)}
          />
        ))}
      </div>
      <div className="flex items-center gap-0.5" role="radiogroup" aria-label={t("Pen width")}>
        {WIDTHS.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={value === width}
            aria-label={t("Width {value}", { value })}
            className={cn("flex size-6 shrink-0 items-center justify-center rounded-md border border-transparent hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", value === width && "border-border bg-accent")}
            onClick={() => onWidth(value)}
          >
            <span className="block rounded-full" style={{ width: value + 2, height: value + 2, background: inkOn(color, paper) }} />
          </button>
        ))}
      </div>
    </div>
  );
}

const PICTURE_ICON = "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5a1 1 0 1 0 0-.01";

export interface Pointer {
  id: string;
  name: string;
  cursor: BoardCursor;
}

interface BoardProps {
  strokes: BoardStroke[];
  pointers: Pointer[];
  meId: string | null;
  canDraw: boolean;
  isHost: boolean;
  pictures: Record<string, string>;
  fetchPicture: (attachmentId: string) => void;
  uploadPicture: (file: Blob, name: string) => Promise<string | null>;
  send: (command: Command) => void;
  sendPresence: (command: Command) => boolean;
  onSendToAgent: (image: Blob) => void;
  onNotice: (text: string) => void;
}

interface Pending {
  line: Line;
  at: number;
}

// A drag of the select tool: moving a mark, or pulling one of its corner handles.
interface Drag {
  id: string;
  handle: number | null;
  from: { x: number; y: number };
  points: number[];
}

// The handles of a mark: a line's two ends, or a box's four corners clockwise from the top left.
function handlesOf(line: Line): number[][] {
  if (line.kind === "line" || line.kind === "arrow") {
    return [
      [line.points[0]!, line.points[1]!],
      [line.points[2]!, line.points[3]!],
    ];
  }
  const [left, top, right, bottom] = bounds(line);
  return [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
}

// The cursor over a handle: diagonal arrows on a box's corners, a grab on a line's ends.
function handleCursor(line: Line, handle: number): string {
  if (line.kind === "line" || line.kind === "arrow") {
    return "grab";
  }
  return handle === 0 || handle === 2 ? "nwse-resize" : "nesw-resize";
}

function resized(line: Line, handle: number, x: number, y: number): number[] {
  if (line.kind === "line" || line.kind === "arrow") {
    const points = [...line.points];
    points[handle * 2] = x;
    points[handle * 2 + 1] = y;
    return points;
  }
  let [left, top, right, bottom] = bounds(line);
  if (handle === 0 || handle === 3) left = x;
  if (handle === 1 || handle === 2) right = x;
  if (handle === 0 || handle === 1) top = y;
  if (handle === 2 || handle === 3) bottom = y;
  return [Math.min(left, right), Math.min(top, bottom), Math.max(left, right), Math.max(top, bottom)];
}

export function BoardPane(props: BoardProps) {
  const { strokes, pointers, meId, canDraw, isHost, pictures, fetchPicture, uploadPicture, send, sendPresence, onSendToAgent, onNotice } = props;
  const room = useRef<HTMLDivElement>(null);
  // The board's keys work only while it is on screen (hidden sessions stay mounted) and has focus.
  const shell = useRef<HTMLDivElement>(null);
  const focused = () => {
    const element = shell.current;
    return element !== null && element.offsetParent !== null && element.contains(document.activeElement);
  };
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const base = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef<Line | null>(null);
  const drag = useRef<Drag | null>(null);
  const panning = useRef<{ clientX: number; clientY: number; x: number; y: number } | null>(null);
  const trails = useRef(new Map<string, number[]>());
  const deleting = useRef(new Set<string>());
  const deleteQueue = useRef<string[]>([]);
  const sweeping = useRef(false);
  const placed = useRef(new WeakSet<object>());
  const images = useRef(new Map<string, HTMLImageElement>());
  const cursorAt = useRef(0);
  const queued = useRef<BoardCursor | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [color, setColor] = useState(COLORS[1]!);
  // Paper in the light theme, the night board in the dark one; marks keep their shared colors.
  const paper: Paper = isDark(useAppearance()) ? "dark" : "light";
  const surface = PAPER[paper];
  const [width, setWidth] = useState(WIDTHS[1]!);
  const [tool, setTool] = useState<Tool>("pen");
  const [selected, setSelected] = useState<string | null>(null);
  // What the select tool's cursor shows: a hand over a mark, arrows over a handle, a closed hand while dragging.
  const [pointerStyle, setPointerStyle] = useState<string | undefined>(undefined);
  const [moving, setMoving] = useState<{ id: string; points: number[] } | null>(null);
  const [moved, setMoved] = useState<Record<string, { points: number[]; at: number }>>({});
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [typing, setTyping] = useState<{ x: number; y: number; value: string } | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [frame, setFrame] = useState(0);
  const [loaded, setLoaded] = useState(0);
  const [baseVersion, setBaseVersion] = useState(0);
  const redraw = () => setFrame((value) => value + 1);

  // What the board shows: the host's strokes, with a move still on its way already in place.
  const shown: BoardStroke[] = strokes.map((stroke) => (moved[stroke.id] ? { ...stroke, points: moved[stroke.id]!.points as BoardStroke["points"] } : stroke));
  const byId = (id: string | null) => shown.find((stroke) => stroke.id === id) ?? null;
  const editable = (stroke: BoardStroke) => stroke.author_id === meId || isHost;

  // A camera over an endless board, as in Miro: (x, y) is the board point at the view's top left,
  // and at zoom 1 one board width spans the panel. Panning and zooming move the camera, never the marks.
  const [camera, setCamera] = useState({ x: -0.04, y: -0.04, zoom: 1 });
  const zoom = camera.zoom;
  const size = view;
  const scale = view.width * zoom;
  const pixelRatio = () => Math.min(window.devicePixelRatio || 1, 2);
  const clampCamera = (x: number, y: number, z: number) => ({
    x: Math.min(REACH, Math.max(-REACH - view.width / (view.width * z), x)),
    y: Math.min(REACH, Math.max(-REACH - view.height / (view.width * z), y)),
    zoom: z,
  });

  // Zooming keeps the board point under the pointer (or the middle of the view) where it is on screen.
  const zoomTo = (next: number, at?: { clientX: number; clientY: number }) => {
    const element = room.current;
    const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    if (!element || scale === 0 || target === zoom) {
      return;
    }
    const box = element.getBoundingClientRect();
    const left = at ? at.clientX - box.left : box.width / 2;
    const top = at ? at.clientY - box.top : box.height / 2;
    const pointX = camera.x + left / scale;
    const pointY = camera.y + top / scale;
    const nextScale = view.width * target;
    setCamera(clampCamera(pointX - left / nextScale, pointY - top / nextScale, target));
  };
  const panBy = (dx: number, dy: number) => setCamera((current) => clampCamera(current.x + dx / scale, current.y + dy / scale, current.zoom));

  // Shows every mark at once, or the start of the board when it is empty.
  const fitAll = () => {
    const boxes = shown.filter((stroke) => stroke.kind !== "erase").map(bounds);
    if (boxes.length === 0 || view.width === 0) {
      setCamera({ x: -0.04, y: -0.04, zoom: 1 });
      return;
    }
    const [left, top, right, bottom] = [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
    const margin = 0.08;
    const fitScale = Math.min(view.width / (right - left + margin * 2), view.height / (bottom - top + margin * 2));
    const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fitScale / view.width));
    const nextScale = view.width * target;
    setCamera(clampCamera((left + right) / 2 - view.width / nextScale / 2, (top + bottom) / 2 - view.height / nextScale / 2, target));
  };
  const reach = scale > 0 ? REACH_PX / scale : 0.01;
  const picture: Pictures = (id) => {
    const image = images.current.get(id);
    return image?.complete && image.naturalWidth > 0 ? image : undefined;
  };

  useLayoutEffect(() => {
    const element = room.current;
    if (!element) {
      return;
    }
    const fit = () => setView({ width: element.clientWidth, height: element.getBoundingClientRect().height });
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();
    return () => observer.disconnect();
  }, []);

  // Pictures on the board are asked for once and drawn when they load.
  useEffect(() => {
    for (const stroke of strokes) {
      const id = stroke.image;
      if (!id || images.current.has(id)) {
        continue;
      }
      const url = pictures[id];
      if (!url) {
        fetchPicture(id);
        continue;
      }
      const image = new Image();
      image.onload = () => setLoaded((value) => value + 1);
      image.src = url;
      images.current.set(id, image);
    }
  }, [strokes, pictures]);

  // A stroke or a move the host confirmed replaces the copy drawn while it travelled; an old copy goes.
  useEffect(() => {
    setPending((current) => current.filter((item) => !strokes.some((stroke) => stroke.author_id === meId && sameLine(stroke, item.line))));
    setMoved((current) => {
      const kept = Object.entries(current).filter(([id, item]) => {
        const stroke = strokes.find((candidate) => candidate.id === id);
        return stroke !== undefined && !sameLine(stroke, { ...stroke, points: item.points });
      });
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
    });
    deleting.current.forEach((id) => strokes.some((stroke) => stroke.id === id) || deleting.current.delete(id));
    setHidden((current) => (current.size === 0 ? current : new Set([...current].filter((id) => strokes.some((stroke) => stroke.id === id)))));
    setSelected((current) => (current && strokes.some((stroke) => stroke.id === current) ? current : null));
  }, [strokes, meId]);
  useEffect(() => {
    if (pending.length === 0 && Object.keys(moved).length === 0) {
      return;
    }
    const check = setInterval(() => {
      setPending((current) => current.filter((item) => Date.now() - item.at < PENDING_MS));
      setMoved((current) => Object.fromEntries(Object.entries(current).filter(([, item]) => Date.now() - item.at < PENDING_MS)));
    }, 1000);
    return () => clearInterval(check);
  }, [pending.length, Object.keys(moved).length]);

  // Deleted marks leave one by one; one the host keeps after a while comes back into view.
  useEffect(() => {
    const tick = setInterval(() => {
      const next = deleteQueue.current.shift();
      if (next === undefined) {
        return;
      }
      send({ type: "board.erase", stroke_id: next });
      setTimeout(() => {
        deleting.current.delete(next);
        setHidden((current) => {
          if (!current.has(next)) {
            return current;
          }
          const kept = new Set(current);
          kept.delete(next);
          return kept;
        });
      }, PENDING_MS);
    }, DELETE_MS);
    return () => clearInterval(tick);
  }, [send]);

  // Others' pens leave a trail from their cursor until their stroke arrives.
  const pointerKey = JSON.stringify(pointers.map((pointer) => [pointer.id, pointer.cursor]));
  useEffect(() => {
    const seen = new Set<string>();
    for (const { id, cursor } of pointers) {
      seen.add(id);
      if (!cursor.ink) {
        trails.current.delete(id);
        continue;
      }
      const trail = trails.current.get(id) ?? [];
      if (trail.at(-2) !== cursor.x || trail.at(-1) !== cursor.y) {
        trail.push(cursor.x, cursor.y);
      }
      trails.current.set(id, trail);
    }
    [...trails.current.keys()].filter((id) => !seen.has(id)).forEach((id) => trails.current.delete(id));
    redraw();
  }, [pointerKey]);

  // Settled marks are drawn once into a layer of their own; a pointer move repaints only what is live.
  const movedKey = JSON.stringify(moved);
  useEffect(() => {
    if (scale === 0) {
      return;
    }
    const ratio = pixelRatio();
    const layer = (base.current ??= document.createElement("canvas"));
    layer.width = Math.round(size.width * ratio);
    layer.height = Math.round(size.height * ratio);
    const context = layer.getContext("2d")!;
    context.setTransform(ratio, 0, 0, ratio, -camera.x * scale * ratio, -camera.y * scale * ratio);
    shown.filter((stroke) => !hidden.has(stroke.id) && stroke.id !== moving?.id).forEach((stroke) => drawLine(context, stroke, scale, picture, paper));
    setBaseVersion((value) => value + 1);
  }, [strokes, size.width, size.height, hidden, movedKey, moving?.id, loaded, camera.x, camera.y, camera.zoom, paper]);

  useEffect(() => {
    const element = canvas.current;
    const layer = base.current;
    if (!element || !layer || scale === 0) {
      return;
    }
    const ratio = pixelRatio();
    if (element.width !== layer.width || element.height !== layer.height) {
      element.width = layer.width;
      element.height = layer.height;
    }
    const context = element.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, element.width, element.height);
    context.drawImage(layer, 0, 0);
    context.setTransform(ratio, 0, 0, ratio, -camera.x * scale * ratio, -camera.y * scale * ratio);
    pending.forEach((item) => drawLine(context, item.line, scale, picture, paper));
    const active = moving ? byId(moving.id) : null;
    if (active && moving) {
      drawLine(context, { ...active, points: moving.points }, scale, picture, paper);
    }
    for (const pointer of pointers) {
      const trail = trails.current.get(pointer.id);
      if (trail && trail.length >= 2) {
        drawLine(context, { color: pointer.cursor.color ?? colorFor(pointer.id), width: pointer.cursor.width ?? WIDTHS[1]!, points: trail }, scale, undefined, paper);
      }
    }
    if (drawing.current) {
      drawLine(context, drawing.current, scale, undefined, paper);
    }
    const chosen = byId(selected);
    if (chosen) {
      const line = moving?.id === chosen.id ? { ...chosen, points: moving.points } : chosen;
      const [left, top, right, bottom] = bounds(line);
      context.save();
      context.strokeStyle = surface.selection;
      context.lineWidth = 1;
      context.setLineDash([5, 4]);
      context.strokeRect(left * scale - 4, top * scale - 4, (right - left) * scale + 8, (bottom - top) * scale + 8);
      context.setLineDash([]);
      if (hasCorners(line.kind)) {
        context.fillStyle = surface.handle;
        for (const [x, y] of handlesOf(line)) {
          context.fillRect(x! * scale - 4, y! * scale - 4, 8, 8);
          context.strokeRect(x! * scale - 4, y! * scale - 4, 8, 8);
        }
      }
      context.restore();
    }
  }, [baseVersion, pending, frame, selected, moving]);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // The board point under the pointer.
  const at = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current!.getBoundingClientRect();
    return {
      x: Math.min(REACH, Math.max(-REACH, camera.x + (event.clientX - rect.left) / scale)),
      y: Math.min(REACH, Math.max(-REACH, camera.y + (event.clientY - rect.top) / scale)),
    };
  };
  const onScreen = (x: number, y: number) => ({ left: (x - camera.x) * scale, top: (y - camera.y) * scale });

  // The cursor goes out at most every CURSOR_MS, always ending on its latest position.
  const flush = () => {
    timer.current = null;
    if (queued.current !== undefined) {
      sendPresence({ type: "presence.cursor", cursor: queued.current });
      cursorAt.current = Date.now();
      queued.current = undefined;
    }
  };
  const share = (cursor: BoardCursor | null, now = false) => {
    queued.current = cursor;
    const wait = CURSOR_MS - (Date.now() - cursorAt.current);
    if (now || wait <= 0) {
      if (timer.current) {
        clearTimeout(timer.current);
      }
      flush();
    } else {
      timer.current ??= setTimeout(flush, wait);
    }
  };
  const cursor = (x: number, y: number, ink: boolean): BoardCursor => ({ x, y, ink, color: ink ? color : null, width: ink ? width : null, surface: "board" });

  const place = (line: Line) => {
    const points = rounded(line.points);
    setPending((current) => [...current, { line: { ...line, points }, at: Date.now() }]);
    send({
      type: "board.draw",
      kind: line.kind ?? "pen",
      text: line.text ?? null,
      image: line.image ?? null,
      color: line.color,
      width: line.width,
      points: points as [number, number, ...number[]],
    });
  };

  // Enter and a click elsewhere both end a text; each one is placed once, and a newer text box stays open.
  const commitText = () => {
    const current = typing;
    if (current === null || placed.current.has(current)) {
      return;
    }
    placed.current.add(current);
    const value = current.value.trim();
    if (value !== "") {
      place({ kind: "text", text: [...value].slice(0, 500).join(""), color, width, points: [current.x, current.y] });
    }
    setTyping((open) => (open === current ? null : open));
  };

  // Anyone deletes their own marks; the host deletes anyone's.
  const remove = (targets: BoardStroke[]) => {
    const fresh = targets.filter((stroke) => editable(stroke) && !hidden.has(stroke.id) && !deleting.current.has(stroke.id));
    if (fresh.length === 0) {
      return;
    }
    fresh.forEach((stroke) => {
      deleting.current.add(stroke.id);
      deleteQueue.current.push(stroke.id);
    });
    setHidden((current) => new Set([...current, ...fresh.map((stroke) => stroke.id)]));
    setSelected(null);
  };
  const sweep = (x: number, y: number) => remove(shown.filter((stroke) => stroke.kind !== "erase" && picks(stroke, x, y, reach)));

  // The topmost mark under the pointer that this person may change.
  const topmost = (x: number, y: number) => [...shown].reverse().find((stroke) => editable(stroke) && !hidden.has(stroke.id) && picks(stroke, x, y, reach)) ?? null;

  const insertPicture = async (file: File | Blob, name: string) => {
    if (!PICTURE_TYPES.includes(file.type)) {
      onNotice(t("{name} is not a picture. The board takes PNG, JPEG, GIF and WebP.", { name }));
      return;
    }
    if (file.size > 2_500_000) {
      onNotice(t("{name} is larger than 2.5 MB", { name }));
      return;
    }
    const local = URL.createObjectURL(file);
    const probe = new Image();
    const ratio = await new Promise<number>((resolve) => {
      probe.onload = () => resolve(probe.naturalHeight / Math.max(1, probe.naturalWidth));
      probe.onerror = () => resolve(0.75);
      probe.src = local;
    });
    const id = await uploadPicture(file, name);
    if (id === null) {
      URL.revokeObjectURL(local);
      onNotice(t("The picture did not reach the host. Try again."));
      return;
    }
    images.current.set(id, probe);
    const middleX = scale > 0 ? camera.x + view.width / scale / 2 : 0.5;
    const middle = scale > 0 ? camera.y + view.height / scale / 2 : 0.4;
    const wide = Math.min(PICTURE_WIDTH, 0.6 / Math.max(ratio, 0.01));
    const tall = wide * ratio;
    const left = Math.min(REACH - wide, Math.max(-REACH, middleX - wide / 2));
    const top = Math.min(REACH - tall, Math.max(-REACH, middle - tall / 2));
    place({ kind: "image", image: id, color: "#ffffff", width: 2, points: [left, top, left + wide, top + tall] });
    setTool("select");
  };

  // Drags the board itself: anyone may look around, viewers too.
  const startPan = (event: PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    panning.current = { clientX: event.clientX, clientY: event.clientY, x: camera.x, y: camera.y };
    setPointerStyle("grabbing");
  };

  const down = (event: PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.closest<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
    if (event.button === 1 || (event.button === 0 && (space.current || !canDraw))) {
      event.preventDefault();
      startPan(event);
      return;
    }
    if (event.button !== 0) {
      return;
    }
    const { x, y } = at(event);
    if (tool === "select") {
      const chosen = byId(selected);
      const handle = chosen && hasCorners(chosen.kind) ? handlesOf(chosen).findIndex(([hx, hy]) => Math.hypot(hx! - x, hy! - y) <= reach * 1.5) : -1;
      const target = handle >= 0 ? chosen : topmost(x, y);
      setSelected(target?.id ?? null);
      if (target) {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: target.id, handle: handle >= 0 ? handle : null, from: { x, y }, points: [...target.points] };
        setPointerStyle(handle >= 0 ? handleCursor(target, handle) : "grabbing");
      } else {
        // An empty spot drags the board, as in Miro.
        startPan(event);
      }
      return;
    }
    if (tool === "delete") {
      event.currentTarget.setPointerCapture(event.pointerId);
      sweeping.current = true;
      sweep(x, y);
      return;
    }
    if (tool === "text") {
      event.preventDefault();
      commitText();
      setTyping({ x, y, value: "" });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const freehand = tool === "pen" || tool === "eraser";
    drawing.current =
      tool === "eraser"
        ? { kind: "erase", color: "#ffffff", width: eraserWidth(width), points: [x, y] }
        : { kind: tool, color, width, points: freehand ? [x, y] : [x, y, x, y] };
    share(cursor(x, y, tool === "pen"), true);
    redraw();
  };

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const pan = panning.current;
    if (pan) {
      setCamera(clampCamera(pan.x - (event.clientX - pan.clientX) / scale, pan.y - (event.clientY - pan.clientY) / scale, zoom));
      return;
    }
    const { x, y } = at(event);
    const dragged = drag.current;
    if (!dragged && tool === "select" && canDraw) {
      const chosen = byId(selected);
      const handle = chosen && hasCorners(chosen.kind) ? handlesOf(chosen).findIndex(([hx, hy]) => Math.hypot(hx! - x, hy! - y) <= reach * 1.5) : -1;
      const next = chosen && handle >= 0 ? handleCursor(chosen, handle) : topmost(x, y) ? "grab" : undefined;
      if (next !== pointerStyle) {
        setPointerStyle(next);
      }
    }
    if (dragged) {
      const stroke = byId(dragged.id);
      if (stroke) {
        const points =
          dragged.handle === null ? shifted(dragged.points, x - dragged.from.x, y - dragged.from.y) : resized({ ...stroke, points: dragged.points }, dragged.handle, x, y);
        setMoving({ id: dragged.id, points });
      }
      share(cursor(x, y, false));
      return;
    }
    if (tool === "delete" && sweeping.current) {
      sweep(x, y);
    }
    const line = drawing.current;
    if (line && line.kind !== "pen" && line.kind !== "erase") {
      line.points[2] = x;
      line.points[3] = y;
      redraw();
    } else if (line && Math.hypot(x - line.points.at(-2)!, y - line.points.at(-1)!) >= MIN_STEP) {
      line.points.push(x, y);
      redraw();
    }
    share(cursor(x, y, line !== null && line.kind === "pen"));
  };

  const up = (event: PointerEvent<HTMLCanvasElement>) => {
    if (panning.current) {
      panning.current = null;
      setPointerStyle(space.current || tool === "select" ? "grab" : undefined);
      return;
    }
    sweeping.current = false;
    const dragged = drag.current;
    drag.current = null;
    if (dragged) {
      setPointerStyle(dragged.handle === null ? "grab" : pointerStyle);
      const done = moving?.id === dragged.id ? moving.points : null;
      setMoving(null);
      if (done && done.some((value, index) => Math.abs(value - dragged.points[index]!) > 1e-4)) {
        const points = rounded(done);
        setMoved((current) => ({ ...current, [dragged.id]: { points, at: Date.now() } }));
        send({ type: "board.move", stroke_id: dragged.id, points: points as [number, number, ...number[]] });
      }
      return;
    }
    const line = drawing.current;
    drawing.current = null;
    if (!line) {
      return;
    }
    const { x, y } = at(event);
    const freehand = line.kind === "pen" || line.kind === "erase";
    const slip = !freehand && Math.hypot(line.points[2]! - line.points[0]!, line.points[3]! - line.points[1]!) < MIN_SHAPE;
    // The stroke goes before the pen lifts, so the others' trail turns into the stroke without a gap.
    if (!slip) {
      place({ ...line, points: freehand ? thin(line.points) : line.points });
    }
    share(cursor(x, y, false), true);
    redraw();
  };

  const mine = strokes.filter((stroke) => stroke.author_id === meId && !deleting.current.has(stroke.id) && !hidden.has(stroke.id));
  const undo = () => {
    const last = mine.at(-1);
    if (last) {
      remove([last]);
    }
  };

  // Ctrl+Z or Cmd+Z takes back your last mark, while the board is on screen and has focus, and
  // you are not typing on it. Elsewhere those keys belong to whatever has focus.
  const latestUndo = useRef(undo);
  latestUndo.current = undo;
  useEffect(() => {
    if (!canDraw) {
      return;
    }
    const key = (event: KeyboardEvent) => {
      const typingHere = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]") !== null;
      if (focused() && !typingHere && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        latestUndo.current();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [canDraw]);

  // As in Miro: Ctrl or Cmd with the wheel, or a pinch, zooms around the pointer; two fingers or the
  // wheel pan, Shift turning the wheel sideways.
  const latestZoom = useRef(zoomTo);
  latestZoom.current = zoomTo;
  const latestPan = useRef(panBy);
  latestPan.current = panBy;
  useEffect(() => {
    const element = room.current;
    if (!element) {
      return;
    }
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const lines = event.deltaMode === 1 ? 16 : 1;
      if (event.ctrlKey || event.metaKey) {
        // A pinch sends small steps; a mouse wheel notch is large, so one notch zooms by at most a third.
        const step = Math.max(-60, Math.min(60, event.deltaY * lines));
        latestZoom.current(zoom * Math.exp(-step * 0.005), event);
      } else if (event.shiftKey && event.deltaX === 0) {
        latestPan.current(event.deltaY * lines, 0);
      } else {
        latestPan.current(event.deltaX * lines, event.deltaY * lines);
      }
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [zoom]);

  // Holding Space turns the pointer into a hand that drags the board, as in Miro and Figma, while
  // the board has focus. A button reached from the keyboard keeps Space for pressing it.
  const space = useRef(false);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.code !== "Space") {
        return;
      }
      const down = event.type === "keydown";
      const target = event.target instanceof Element ? event.target : null;
      const typingHere = target?.closest("input, textarea, select, [contenteditable]") != null;
      const pressingButton = target?.closest("button, a, [role=button], [role=radio], [role=menuitem]") != null && target.matches(":focus-visible");
      // Letting go always ends the hand, wherever focus went meanwhile.
      if (down ? focused() && !typingHere && !pressingButton : space.current) {
        if (down) {
          event.preventDefault();
        }
        if (space.current !== down) {
          space.current = down;
          setPointerStyle(down ? "grab" : undefined);
        }
      }
    };
    window.addEventListener("keydown", press);
    window.addEventListener("keyup", press);
    return () => {
      window.removeEventListener("keydown", press);
      window.removeEventListener("keyup", press);
    };
  }, []);

  const toAgent = () =>
    void boardImage([...shown.filter((stroke) => !hidden.has(stroke.id)), ...pending.map((item) => item.line)], picture)
      .then(onSendToAgent)
      .catch(() => undefined);

  const paste = (event: ClipboardEvent<HTMLElement>) => {
    const file = [...event.clipboardData.files].find((item) => PICTURE_TYPES.includes(item.type));
    if (canDraw && file && !(event.target instanceof HTMLTextAreaElement)) {
      event.preventDefault();
      void insertPicture(file, file.name || "pasted-picture.png");
    }
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    const file = [...event.dataTransfer.files].find((item) => PICTURE_TYPES.includes(item.type));
    if (canDraw && file) {
      event.preventDefault();
      void insertPicture(file, file.name);
    }
  };

  const iconButton = (picked: boolean) =>
    cn(
      "flex size-7 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
      picked && "border-border bg-accent text-foreground",
    );
  const pickTool = (kind: Tool) => {
    setTool(kind);
    if (kind !== "select") {
      setSelected(null);
    }
  };
  // How much of the toolbar fits on one row, from its own width.
  const bar = useRef<HTMLDivElement>(null);
  const [barWidth, setBarWidth] = useState(800);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => setBarWidth(entry?.borderBoxSize[0]?.inlineSize ?? 800));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [clearing, setClearing] = useState(false);
  const allTools = TOOLS.map((item) => item.kind);
  const inlineTools: Tool[] = barWidth >= 520 ? allTools : barWidth >= 400 ? ["select", "pen", "line", "arrow", "rect", "text", "eraser"] : ["select", "pen", "text"];
  const menuTools = allTools.filter((kind) => !inlineTools.includes(kind));
  const inlinePicture = barWidth >= 520;
  const inlineStyle = barWidth >= 760;
  const wide = barWidth >= 760;
  const sendLabel = barWidth >= 440;

  return (
    <div
      ref={shell}
      className="flex min-h-0 flex-1 flex-col outline-none"
      aria-label={t("Board")}
      tabIndex={-1}
      onPaste={paste}
      onKeyDown={(event) => {
        const chosen = byId(selected);
        if (chosen && (event.key === "Delete" || event.key === "Backspace") && !(event.target instanceof HTMLTextAreaElement)) {
          event.preventDefault();
          remove([chosen]);
        }
      }}
    >
      {/* One row at every width: what does not fit moves into the tools menu and the pen popover. */}
      <div ref={bar} className="flex h-10 shrink-0 items-center gap-0.5 overflow-hidden border-b px-2" role="toolbar" aria-label={t("Board tools")}>
        {canDraw ? (
          <>
            <div className="flex items-center gap-0.5" role="radiogroup" aria-label={t("Tool")}>
              {TOOLS.filter((item) => inlineTools.includes(item.kind)).map((item) => (
                <Tip key={item.kind} label={t(item.label)} keys={TOOL_KEYS[item.kind]}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={item.kind === tool}
                    aria-label={t(item.label)}
                    className={iconButton(item.kind === tool)}
                    onClick={() => pickTool(item.kind)}
                  >
                    <ToolIcon path={ICONS[item.kind]} />
                  </button>
                </Tip>
              ))}
            </div>
            {menuTools.length > 0 || !inlinePicture ? (
              <Menu>
                <Tip label={t("More tools")}>
                  <MenuTrigger render={<button type="button" aria-label={t("More tools")} className={cn(iconButton(menuTools.includes(tool)), "w-auto gap-0.5 px-1")} />}>
                    <ToolIcon path={ICONS[menuTools.includes(tool) ? tool : (menuTools[0] ?? "rect")]} />
                    <ChevronDownIcon className="size-3 opacity-60" />
                  </MenuTrigger>
                </Tip>
                <MenuPopup align="start" className="min-w-52">
                  <MenuRadioGroup value={tool} onValueChange={(value) => pickTool(value as Tool)}>
                    {TOOLS.filter((item) => menuTools.includes(item.kind)).map((item) => (
                      <MenuRadioItem key={item.kind} value={item.kind}>
                        <span className="flex min-w-0 items-center gap-2">
                          <ToolIcon path={ICONS[item.kind]} />
                          <span className="truncate">{t(item.label)}</span>
                          {TOOL_KEYS[item.kind] ? <MenuShortcut>{TOOL_KEYS[item.kind]}</MenuShortcut> : null}
                        </span>
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                  {!inlinePicture ? (
                    <>
                      {menuTools.length > 0 ? <MenuSeparator /> : null}
                      <MenuItem onClick={() => picker.current?.click()}>
                        <ToolIcon path={PICTURE_ICON} /> {t("Add a picture")}
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            ) : null}
            {inlinePicture ? (
              <Tip label={t("Add a picture, or paste or drop one")}>
                <button type="button" className={iconButton(false)} aria-label={t("Add a picture")} onClick={() => picker.current?.click()}>
                  <ToolIcon path={PICTURE_ICON} />
                </button>
              </Tip>
            ) : null}
            <input
              ref={picker}
              type="file"
              accept={PICTURE_TYPES.join(",")}
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  void insertPicture(file, file.name);
                }
              }}
            />
            <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />
            {inlineStyle ? (
              <PenStyle color={color} width={width} paper={paper} onColor={setColor} onWidth={setWidth} />
            ) : (
              <Popover.Root>
                <Tip label={t("Pen color and width")}>
                  <Popover.Trigger render={<button type="button" aria-label={t("Pen color and width")} className={iconButton(false)} />}>
                    <span className="block rounded-full ring-2 ring-background ring-offset-1 ring-offset-foreground/20" style={{ width: width + 6, height: width + 6, background: inkOn(color, paper) }} />
                  </Popover.Trigger>
                </Tip>
                <Popover.Portal>
                  <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-[130]">
                    <Popover.Popup className="dropdown-glass origin-(--transform-origin) rounded-xl p-2 shadow-[0_18px_44px_-18px_rgb(0_0_0/60%)] outline-none transition-[opacity,scale] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
                      <PenStyle color={color} width={width} paper={paper} onColor={setColor} onWidth={setWidth} />
                    </Popover.Popup>
                  </Popover.Positioner>
                </Popover.Portal>
              </Popover.Root>
            )}
            <Tip label={t("Undo your last mark")} keys="⌘Z">
              <button type="button" className={iconButton(false)} onClick={undo} disabled={mine.length === 0} aria-label={t("Undo")}>
                <Undo2Icon className="size-3.5" />
              </button>
            </Tip>
          </>
        ) : (
          <span className="truncate px-1 text-xs text-muted-foreground">{t("Viewers watch the board")}</span>
        )}
        <span className="grow" />
        {isHost ? (
          <Tip label={t("Clear the board for everyone")}>
            <Button size="xs" variant="ghost-destructive" className={cn("shrink-0", !wide && "w-6 px-0")} aria-label={t("Clear all")} onClick={() => setClearing(true)} disabled={strokes.length === 0}>
              <BrushCleaningIcon />
              {wide ? t("Clear all") : null}
            </Button>
          </Tip>
        ) : canDraw ? (
          <Tip label={t("Clear your own marks")}>
            <Button size="xs" variant="ghost-muted" className={cn("shrink-0", !wide && "w-6 px-0")} aria-label={t("Clear mine")} onClick={() => send({ type: "board.clear", mine: true })} disabled={mine.length === 0}>
              <BrushCleaningIcon />
              {wide ? t("Clear mine") : null}
            </Button>
          </Tip>
        ) : null}
        {canDraw ? (
          <Tip label={t("Send a picture of the board to the agent")}>
            <Button size="xs" variant="outline" className={cn("ms-1 shrink-0", !sendLabel && "w-7 px-0")} aria-label={t("Send to agent")} onClick={toAgent} disabled={strokes.length + pending.length === 0}>
              <SendIcon />
              {sendLabel ? t("Send to agent") : null}
            </Button>
          </Tip>
        ) : null}
      </div>
      <Dialog open={clearing} onOpenChange={setClearing}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Clear the board for everyone?")}</DialogTitle>
            <DialogDescription>{t("Every mark and picture goes, for everyone in the session. This cannot be undone.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setClearing(false)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                send({ type: "board.clear", mine: false });
                setClearing(false);
              }}
            >
              {t("Clear the board")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <div
        ref={room}
        className="relative min-h-0 flex-1 overflow-hidden overscroll-contain bg-background"
        onDragOver={(event) => {
          if (canDraw && event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
          }
        }}
        onDrop={drop}
      >
        <div
          className="relative overflow-hidden"
          style={(() => {
            // The dots move and scale with the board; they thin out when zoomed far out.
            let step = 0.025 * scale;
            while (step > 0 && step < GRID_PX) {
              step *= 4;
            }
            return {
              width: size.width,
              height: size.height,
              backgroundColor: surface.background,
              backgroundImage: `radial-gradient(circle, ${surface.dots} 1px, transparent 1.2px)`,
              backgroundSize: `${step}px ${step}px`,
              backgroundPosition: `${-((camera.x * scale) % step)}px ${-((camera.y * scale) % step)}px`,
            };
          })()}
        >
          <canvas
            ref={canvas}
            className={cn("absolute inset-0 touch-none", canDraw && (tool === "text" ? "cursor-text" : tool === "select" ? "cursor-default" : "cursor-crosshair"))}
            style={{ width: size.width, height: size.height, cursor: panning.current ? "grabbing" : space.current || tool === "select" ? pointerStyle : undefined }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onPointerLeave={() => (drawing.current || drag.current || panning.current ? undefined : share(null, true))}
            onAuxClick={(event) => event.preventDefault()}
          />
          {typing ? (
            <textarea
              autoFocus
              className="absolute z-[2] min-w-30 resize-none rounded border border-dashed border-muted-foreground bg-background/70 px-1 leading-tight font-medium outline-none [field-sizing:content]"
              value={typing.value}
              rows={1}
              placeholder={t("Type, then Enter to place")}
              style={{ ...onScreen(typing.x, typing.y), color: inkOn(color, paper), fontSize: textSize(width, scale), fontFamily: '"IBM Plex Sans", "Helvetica Neue", Arial, sans-serif' }}
              onChange={(event) => setTyping({ ...typing, value: event.target.value })}
              onBlur={commitText}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  commitText();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setTyping(null);
                }
              }}
            />
          ) : null}
          {pointers.map(({ id, name, cursor: where }) => (
            <div key={id} className="pointer-events-none absolute transition-[left,top] duration-[60ms] ease-linear motion-reduce:transition-none" style={onScreen(where.x, where.y)} aria-hidden="true">
              <svg width="16" height="18" viewBox="0 0 16 18" className="block" style={{ fill: inkOn(colorFor(id), paper), stroke: surface.background, strokeWidth: 1.2 }}>
                <path d="M1 1 L1 15 L5 11 L8 17 L10.5 16 L7.5 10 L13 10 Z" />
              </svg>
              <span className="absolute start-3 top-3.5 rounded px-1.5 text-2xs font-semibold whitespace-nowrap" style={{ background: inkOn(colorFor(id), paper), color: surface.background }}>
                {name}
              </span>
            </div>
          ))}
        </div>
        {/* The zoom control sits on the board, so it follows the board's paper. */}
        <div
          className={cn(
            "absolute end-2.5 bottom-2.5 flex items-center rounded-full border text-xs backdrop-blur-md",
            paper === "dark"
              ? "border-white/10 bg-[#1c1c20]/85 text-white/70 shadow-[0_8px_24px_-12px_rgb(0_0_0/60%)] [&_button:hover]:text-white"
              : "border-black/10 bg-white/90 text-[#3a3833] shadow-[0_8px_24px_-14px_rgb(46_42_36/35%)] [&_button:hover]:text-black",
            "[&_button]:focus-visible:ring-2 [&_button]:focus-visible:ring-ring [&_button]:focus-visible:outline-none",
          )}
          role="group"
          aria-label={t("Zoom")}
        >
          <button type="button" className="rounded-s-full px-2.5 py-1 disabled:opacity-35" onClick={() => zoomTo(zoom / ZOOM_STEP)} disabled={zoom <= MIN_ZOOM} aria-label={t("Zoom out")} title={t("Zoom out")}>
            <MinusIcon className="size-3.5" />
          </button>
          <button type="button" className="min-w-12 py-1 tabular-nums" onClick={() => zoomTo(1)} title={t("Back to 100%")}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="px-2.5 py-1 disabled:opacity-35" onClick={() => zoomTo(zoom * ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} aria-label={t("Zoom in")} title={t("Zoom in")}>
            <PlusIcon className="size-3.5" />
          </button>
          <button type="button" className={cn("rounded-e-full border-s px-2.5 py-1", paper === "dark" ? "border-white/10" : "border-black/10")} onClick={fitAll} title={t("Show everything on the board")}>
            {t("Fit")}
          </button>
        </div>
      </div>
    </div>
  );
}
