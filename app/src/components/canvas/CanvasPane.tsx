// The wide pane beside the chat: the site the host shares, the board everyone draws on, or what changed in git. It
// sits where T3 Code puts its side views, with an edge to drag it wider.
import { label, uploadFile, type Command, type FeedItem, type Projection } from "@plural/client";
import { EllipsisIcon, FileTextIcon, GitCompareArrowsIcon, GlobeIcon, MaximizeIcon, MinimizeIcon, PenToolIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { t } from "~/i18n";
import type { CanvasDoc } from "~/lib/canvas";
import { usePhone } from "~/lib/device";
import type { Site } from "~/lib/site";
import type { Changes } from "~/session/useChanges";
import { cn } from "~/lib/utils";
import { useShortcutKeys } from "~/state/shortcuts";
import { ResizeHandle } from "../ResizeHandle";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tip } from "../ui/tip";
import { Skeleton } from "../ui/skeleton";
import type { Selector } from "../chat/SelectionLayer";
import { Spinner } from "../ui/spinner";
import { BoardPane, type Pointer } from "./BoardPane";
import { ChangesPane, type DiffTarget } from "./ChangesPane";
import { DocPane } from "./DocPane";
import type { StoryHost } from "./StoryView";
import { PreviewPane } from "./PreviewPane";

export type CanvasTab = "preview" | "board" | "doc" | "changes";

interface CanvasPaneProps {
  tab: CanvasTab;
  onTab: (tab: CanvasTab) => void;
  onClose: () => void;
  width: number;
  onWidth: (width: number) => void;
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
  docs: CanvasDoc[];
  docId: string | null;
  onDoc: (id: string) => void;
  site: Site;
  selectors: Selector[];
  /** Sends the agent what someone pointed at on the built page. */
  onAsk: (text: string) => void;
  /** Git in the session's folder; null when the folder is not on this computer. */
  changes: Changes | null;
  story: StoryHost;
  diffTarget: DiffTarget | null;
  onOpenDiff: (file: string | null, commit: string | null) => void;
  onFileHistory: (path: string) => void;
  /** How much of the right edge the docked details panel takes, as a CSS length. */
  beside: string;
}

export function CanvasPane(props: CanvasPaneProps) {
  const keys = useShortcutKeys();
  const { tab, onTab, onClose, projection, isHost, send } = props;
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
  // A diff wants the width, and is read instead of the chat; the rest is looked at beside it.
  const [fulls, setFulls] = useState<Partial<Record<CanvasTab, boolean>>>({ changes: true });
  const full = fulls[tab] ?? false;
  // On a phone the canvas has no chat beside it to share the width with.
  const phone = usePhone();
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
  const tabs: { id: CanvasTab; label: string; icon: typeof GlobeIcon }[] = [
    ...(state.preview || isHost ? [{ id: "preview" as const, label: t("Preview"), icon: GlobeIcon }] : []),
    { id: "board", label: t("Board"), icon: PenToolIcon },
    ...(props.changes ? [{ id: "changes" as const, label: t("Changes"), icon: GitCompareArrowsIcon }] : []),
    ...(doc ? [{ id: "doc" as const, label: t("Documents"), icon: FileTextIcon }] : []),
  ];

  const toAgent = async (image: Blob) => {
    const id = await uploadFile(image, `board-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`, projection, send);
    if (id === null) {
      props.notify(t("The picture did not reach the host. Try again."));
      return;
    }
    send({ type: "prompt.submit", text: t("Take a look at the board."), attachments: [id] });
    props.flash(t("The board went to the agent"));
  };

  return (
    <aside
      className={cn("@container/canvas flex min-w-[min(18rem,40%)] shrink flex-col border-s bg-background", phone ? "absolute inset-0 z-30" : full ? "absolute inset-0 z-30 @4xl:end-(--beside)" : "relative")}
      style={phone ? undefined : full ? ({ "--beside": props.beside } as CSSProperties) : { width: props.width, maxWidth: "70%" }}
      aria-label={tabs.find((item) => item.id === tab)?.label}
      // Escape closes a document or the changes only from inside it; the board and the preview keep theirs.
      onKeyDown={(event) => {
        if ((tab === "doc" || tab === "changes") && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      {full || phone ? null : <ResizeHandle side="right" width={props.width} onWidth={props.onWidth} />}
      <header className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b px-2.5">
        <div className="no-drag flex items-center rounded-lg bg-muted/60 p-0.5" role="tablist">
          {tabs.map((item) => (
            <Tip key={item.id} label={item.label}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                aria-label={item.label}
                onClick={() => onTab(item.id)}
                className={cn(
                  "relative flex h-6 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @sm/canvas:px-2.5",
                  tab === item.id && "bg-background text-foreground shadow-xs",
                )}
              >
                <item.icon className="size-3.5" />
                <span className="hidden @sm/canvas:inline">{item.label}</span>
                {item.id === "preview" && state.preview ? <span className="size-1.5 rounded-full bg-success" aria-hidden /> : null}
              </button>
            </Tip>
          ))}
        </div>
        <span className="grow" />
        <div className="no-drag flex items-center gap-0.5">
          {tab === "board" && canDraw && state.board.open ? (
            <>
              <Button size="xs" variant="ghost-muted" className="hidden @md/canvas:inline-flex" onClick={() => send({ type: "board.open", open: false })}>
                {t("Close for everyone")}
              </Button>
              <Menu>
                <Tip label={t("More")}>
                  <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" className="@md/canvas:hidden" aria-label={t("More")} />}>
                    <EllipsisIcon />
                  </MenuTrigger>
                </Tip>
                <MenuPopup align="end">
                  <MenuItem onClick={() => send({ type: "board.open", open: false })}>{t("Close for everyone")}</MenuItem>
                </MenuPopup>
              </Menu>
            </>
          ) : null}
          <Tip label={full ? t("Back to half the screen") : t("Full screen")}>
            <Button size="icon-xs" variant="ghost-muted" className="phone:hidden" aria-label={full ? t("Back to half the screen") : t("Full screen")} aria-pressed={full} onClick={() => setFulls({ ...fulls, [tab]: !full })}>
              {full ? <MinimizeIcon /> : <MaximizeIcon />}
            </Button>
          </Tip>
          <Tip label={t("Hide")} keys={tab === "board" || tab === "preview" ? keys(tab) : null}>
            <Button size="icon-xs" variant="ghost-muted" aria-label={t("Hide")} onClick={onClose}>
              <XIcon />
            </Button>
          </Tip>
        </div>
      </header>
      {tab === "changes" ? (
        props.changes ? <ChangesPane changes={props.changes} target={props.diffTarget} onOpen={props.onOpenDiff} onHistory={props.onFileHistory} story={props.story} /> : null
      ) : tab === "doc" ? (
        doc ? (
          <DocPane
            doc={doc}
            docs={props.docs}
            onPick={props.onDoc}
            selectors={props.selectors}
            site={{ site: props.site, ...room }}
          />
        ) : null
      ) : tab === "preview" ? (
        <PreviewPane preview={state.preview ?? null} isHost={isHost} items={props.items} send={send} openPreview={props.openPreview} room={room} />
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
    </aside>
  );
}
