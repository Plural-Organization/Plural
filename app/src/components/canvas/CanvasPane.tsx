// The tools of the session's panel that everyone sees: the site the host shares, the board, the documents. And the
// wide diff, which is read in the place of the chat, beside the list of the changes.
import { label, uploadFile, type Command, type FeedItem, type Projection } from "@plural/client";
import { MaximizeIcon, MinimizeIcon, PenToolIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { t } from "~/i18n";
import type { CanvasDoc } from "~/lib/canvas";
import { usePhone } from "~/lib/device";
import type { Tool } from "~/lib/panel";
import type { Site } from "~/lib/site";
import type { Changes } from "~/session/useChanges";
import { cn } from "~/lib/utils";
import { ResizeHandle } from "../ResizeHandle";
import { Button } from "../ui/button";
import { Tip } from "../ui/tip";
import { Skeleton } from "../ui/skeleton";
import type { Selector } from "../chat/SelectionLayer";
import { Spinner } from "../ui/spinner";
import { BoardPane, type Pointer } from "./BoardPane";
import { ChangesPane, type DiffTarget } from "./ChangesPane";
import { DocPane } from "./DocPane";
import type { StoryHost } from "./StoryView";
import { BrowserPane } from "../browser/BrowserPane";
import { PreviewPane } from "./PreviewPane";

interface ToolPaneProps {
  tool: Exclude<Tool, "terminal">;
  projection: Projection;
  items: FeedItem[];
  isHost: boolean;
  pictures: Record<string, string>;
  fetchPicture: (attachmentId: string) => void;
  send: (command: Command) => void;
  sendPresence: (command: Command) => boolean;
  openPreview: (previewId: string) => Promise<string>;
  notify: (text: string) => void;
  flash: (text: string) => void;
  /** The session whose own tabs the built-in browser has here; null where only the shared page shows. */
  browser: string | null;
  onToolEmpty: () => void;
  docs: CanvasDoc[];
  docId: string | null;
  /** The documents with a tab, in the order they were opened. */
  openDocs: CanvasDoc[];
  onDoc: (id: string) => void;
  onCloseDoc: (id: string) => void;
  site: Site;
  selectors: Selector[];
  /** Sends the agent what someone pointed at on the built page. */
  onAsk: (text: string) => void;
}

export function ToolPane(props: ToolPaneProps) {
  const { tool, projection, isHost, send } = props;
  const state = projection.state;
  const me = projection.me;
  // The board is asked for and appears when the host says it is open: the button waits in between.
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(false), 8000);
    return () => clearTimeout(timer);
  }, [opening]);
  useEffect(() => {
    if (state.board.open) setOpening(false);
  }, [state.board.open]);
  const canDraw = me !== undefined && me.role !== "viewer";
  const doc = props.docs.find((item) => item.id === props.docId) ?? props.docs.at(-1) ?? null;
  const pointerKey = JSON.stringify([...projection.cursors]);
  // A pointer is on the board or on the site preview, and shows only there.
  const everyone: Pointer[] = useMemo(
    () =>
      [...projection.cursors]
        .filter(([id]) => id !== projection.meId)
        .map(([id, cursor]) => ({ id, cursor, name: state.participants[id] ? label(state, state.participants[id]!) : t("someone") })),
    [pointerKey, state.participants, projection.meId],
  );
  const pointers = useMemo(() => everyone.filter((pointer) => pointer.cursor.surface !== "preview"), [everyone]);
  const sitePointers = useMemo(() => everyone.filter((pointer) => pointer.cursor.surface === "preview"), [everyone]);
  // What a framed page shares with the room: the site built from the files and the host's server alike.
  const room = { pointers: sitePointers, echo: projection.meId === null ? undefined : projection.cursors.get(projection.meId), canPick: canDraw, sendPresence: props.sendPresence, onAsk: props.onAsk, onNotice: props.flash };
  const toAgent = async (image: Blob) => {
    const id = await uploadFile(image, `board-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`, projection, send);
    if (id === null) {
      props.notify(t("The picture did not reach the host. Try again."));
      return;
    }
    send({ type: "prompt.submit", text: t("Take a look at the board."), attachments: [id] });
    props.flash(t("The board went to the agent"));
  };

  const preview = (onOwnTab: ((url: string) => void) | null) => <PreviewPane preview={state.preview ?? null} isHost={isHost} items={props.items} send={send} openPreview={props.openPreview} room={room} onOwnTab={onOwnTab} />;

  return (
    <div className="@container/canvas flex min-h-0 flex-1 flex-col">
      {tool === "doc" ? (
        doc ? (
          <DocPane
            doc={doc}
            docs={props.docs}
            open={props.openDocs}
            onPick={props.onDoc}
            onClose={props.onCloseDoc}
            selectors={props.selectors}
            site={{ site: props.site, ...room }}
          />
        ) : null
      ) : tool === "preview" ? (
        props.browser === null ? preview(null) : <BrowserPane room={props.browser} preview={state.preview ?? null} send={send} shared={preview} onEmpty={props.onToolEmpty} />
      ) : state.board.open ? (
        <BoardPane
          strokes={state.board.strokes}
          pointers={pointers}
          meId={projection.meId}
          canDraw={canDraw}
          isHost={isHost}
          pictures={props.pictures}
          fetchPicture={props.fetchPicture}
          uploadPicture={(file, name) => uploadFile(file, name, projection, send)}
          send={send}
          sendPresence={props.sendPresence}
          onSendToAgent={(image) => void toAgent(image)}
          onNotice={props.notify}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center">
          <span className="mb-2 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground ring-1 ring-border">
            <PenToolIcon className="size-5" />
          </span>
          <p className="text-sm font-medium text-foreground">{t("The board is closed")}</p>
          <p className="max-w-xs text-xs text-pretty text-muted-foreground">{t("Open it to sketch with your team and the agent. Everyone in the session sees it live.")}</p>
          {canDraw ? (
            <>
            <Button
              size="sm"
              className="mt-3"
              aria-busy={opening}
              disabled={opening}
              onClick={() => {
                setOpening(true);
                send({ type: "board.open", open: true });
              }}
            >
              {opening ? <Spinner size="xs" /> : null}
              {t("Open the board")}
            </Button>
            {opening ? (
              <div aria-busy="true" className="mt-4 flex w-full max-w-xs flex-col gap-2">
                <span className="sr-only" role="status">{t("Opening the board…")}</span>
                <Skeleton className="h-24 w-full rounded-xl" />
              </div>
            ) : null}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

interface DiffPaneProps {
  /** Git in the session's folder. */
  changes: Changes;
  target: DiffTarget | null;
  onOpen: (file: string | null, commit: string | null) => void;
  onHistory: (path: string) => void;
  onClose: () => void;
  width: number;
  onWidth: (width: number) => void;
  /** How much of the right edge the docked panel takes, as a CSS length. */
  beside: string;
  story: StoryHost;
}

export function DiffPane({ changes, target, onOpen, onHistory, onClose, width, onWidth, beside, story }: DiffPaneProps) {
  // A diff wants the width, and is read instead of the chat, until it is put beside it.
  const [full, setFull] = useState(true);
  const phone = usePhone();
  return (
    <aside
      className={cn("@container/canvas flex min-w-[min(18rem,40%)] shrink flex-col border-s bg-background", phone ? "absolute inset-0 z-30" : full ? "absolute inset-0 z-30 @4xl:end-(--beside)" : "relative")}
      style={phone ? undefined : full ? ({ "--beside": beside } as CSSProperties) : { width, maxWidth: "70%" }}
      aria-label={t("Changes")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      {full || phone ? null : <ResizeHandle side="right" width={width} onWidth={onWidth} />}
      <header className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b ps-4 pe-2.5">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{t("Changes")}</h2>
        <FullButton full={full} onFull={setFull} />
        <Tip label={t("Hide")}>
          <Button size="icon-xs" variant="ghost-muted" className="no-drag" aria-label={t("Hide")} onClick={onClose}>
            <XIcon />
          </Button>
        </Tip>
      </header>
      <ChangesPane changes={changes} target={target} onOpen={onOpen} onHistory={onHistory} story={story} />
    </aside>
  );
}

export function FullButton({ full, onFull }: { full: boolean; onFull: (full: boolean) => void }) {
  const label = full ? t("Back to half the screen") : t("Full screen");
  return (
    <Tip label={label}>
      <Button size="icon-xs" variant="ghost-muted" className="no-drag phone:hidden" aria-label={label} aria-pressed={full} onClick={() => onFull(!full)}>
        {full ? <MinimizeIcon /> : <MaximizeIcon />}
      </Button>
    </Tip>
  );
}
