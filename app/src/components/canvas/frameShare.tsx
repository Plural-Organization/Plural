// What a framed page shares with the room, through the bridge running in it: everyone's pointers over the
// page, and a part someone picks to ask the agent about. Used by the site built from the agent's files and
// by the host's server shown through the relay.
import { componentPrompt, type BoardCursor, type Command } from "@plural/client";
import { MousePointerClickIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { t } from "~/i18n";
import { readFrame, TO_FRAME, type FromFrame, type PickedComponent, type ToFrame } from "~/lib/bridge";
import { colorFor } from "~/lib/colors";
import { NOTE_WIDTH, notePlace, type Placed } from "~/lib/frame";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { Pointer } from "./BoardPane";

// The pointer goes out at most this often, like on the board: the relay allows a guest 20 messages a second.
const CURSOR_MS = 100;

export interface RoomShare {
  pointers: Pointer[];
  /** My own pointer as the host sent it back. */
  echo: BoardCursor | undefined;
  canPick: boolean;
  sendPresence: (command: Command) => boolean;
  onAsk: (text: string) => void;
  onNotice: (text: string) => void;
}

interface FrameOptions {
  /** The page a picked part is on, as the agent is told it. */
  page: string;
  /** The origin the bridge runs on; null for a sandboxed page, which has none. */
  origin: string | null;
  /** False where the page gets nothing of the session: no pointers, no names, and its messages are not read. */
  enabled: boolean;
  /** The messages that are the owner's to handle: scrolling, links and errors. */
  onMessage?: (message: FromFrame) => void;
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

export function useFrameShare(frame: RefObject<HTMLIFrameElement | null>, share: RoomShare, { page, origin, enabled, onMessage }: FrameOptions) {
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<PickedComponent | null>(null);

  // A live page can go to other sites, which must not get the names on the pointers: the origin is named.
  const tell = (message: ToFrame) => enabled && frame.current?.contentWindow?.postMessage({ from: TO_FRAME, ...message }, origin ?? "*");
  const cursors = JSON.stringify(share.pointers.map(({ id, name, cursor }) => ({ id, name, color: colorFor(id), x: cursor.x, y: cursor.y })));
  const resend = () => {
    tell({ type: "cursors", list: JSON.parse(cursors) });
    tell({ type: "pick", on: picking });
  };
  useEffect(() => {
    resend();
  }, [cursors, picking]);

  // My own pointer, at most every CURSOR_MS and always ending on where it last was.
  const queued = useRef<BoardCursor | null | undefined>(undefined);
  const sentAt = useRef(0);
  const pointed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    timer.current = null;
    if (queued.current !== undefined) {
      pointed.current ||= queued.current !== null;
      share.sendPresence({ type: "presence.cursor", cursor: queued.current });
      sentAt.current = Date.now();
      queued.current = undefined;
    }
  };
  // A host older than the preview drops the surface and would put this pointer on everyone's board.
  // Only an echo that follows a pointer sent from here tells; one left from the board does not.
  const unknown = useRef(false);
  useEffect(() => {
    if (pointed.current && share.echo && share.echo.surface !== "preview" && !unknown.current) {
      unknown.current = true;
      share.sendPresence({ type: "presence.cursor", cursor: null });
    }
  }, [share.echo]);
  const point = (cursor: BoardCursor | null) => {
    if (!enabled || unknown.current) return;
    queued.current = cursor;
    if (timer.current === null) timer.current = setTimeout(flush, Math.max(0, CURSOR_MS - (Date.now() - sentAt.current)));
  };
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      if (pointed.current) share.sendPresence({ type: "presence.cursor", cursor: null });
    },
    [],
  );

  const closeNote = () => {
    setPicked(null);
    tell({ type: "unmark" });
  };

  const receive = useRef<(event: MessageEvent) => void>(() => undefined);
  receive.current = (event) => {
    if (!enabled || event.source === null || event.source !== frame.current?.contentWindow) return;
    if (origin !== null && event.origin !== origin) return;
    const message = readFrame(event.data);
    if (message === null) return;
    if (message.type === "cursor") point(message.x === null ? null : { x: round(message.x), y: round(message.y), ink: false, color: null, width: null, surface: "preview" });
    else if (message.type === "picked") {
      // Only an answer to a pick this person started: a page cannot put a note and a question up by itself.
      if (!share.canPick || !picking) return;
      setPicked(message.component);
      setPicking(false);
    } else if (message.type === "pick-cancel") setPicking(false);
    else onMessage?.(message);
  };
  useEffect(() => {
    const listen = (event: MessageEvent) => receive.current(event);
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);

  return {
    picking,
    picked,
    resend,
    closeNote,
    leave: () => point(null),
    togglePick: () => {
      closeNote();
      setPicking((value) => !value);
    },
    ask: (note: string) => {
      if (picked === null || note.trim() === "") return;
      share.onAsk(componentPrompt(page, picked, note));
      closeNote();
    },
  };
}

export type FrameShare = ReturnType<typeof useFrameShare>;

export function PickButton({ share }: { share: FrameShare }) {
  return (
    <Button size="xs" variant={share.picking ? "default" : "ghost-muted"} aria-pressed={share.picking} title={t("Point at a part of the page to ask the agent about it")} onClick={share.togglePick}>
      <MousePointerClickIcon />
      {share.picking ? t("Click a part · Esc") : t("Pick")}
    </Button>
  );
}

/** What to say about the picked part, beside it. `frame` is where the page sits inside `box`. */
export function PickNote({ share, box, frame }: { share: FrameShare; box: RefObject<HTMLDivElement | null>; frame?: Placed }) {
  const picked = share.picked;
  const [note, setNote] = useState("");
  useEffect(() => setNote(""), [picked]);
  if (picked === null) return null;
  const place = notePlace(picked.rect, { width: box.current?.clientWidth ?? 600, height: box.current?.clientHeight ?? 600 }, frame);
  return (
    <form
      className="absolute flex flex-col gap-1.5 rounded-xl bg-popover p-2 shadow-lg ring-1 ring-border"
      style={{ width: NOTE_WIDTH, ...place }}
      onSubmit={(event) => {
        event.preventDefault();
        share.ask(note);
      }}
    >
      <code className="truncate font-mono text-2xs text-muted-foreground" title={picked.selector}>
        {picked.selector || picked.tag}
      </code>
      <Textarea
        autoFocus
        rows={2}
        value={note}
        aria-label={t("What should the agent change here?")}
        placeholder={t("What should the agent change here?")}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            share.closeNote();
          } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            share.ask(note);
          }
        }}
      />
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost-muted" type="button" onClick={share.closeNote}>
          {t("Cancel")}
        </Button>
        <Button size="xs" type="submit" disabled={note.trim() === ""}>
          {t("Send to the agent")}
        </Button>
      </div>
    </form>
  );
}
