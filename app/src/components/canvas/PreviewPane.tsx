// The page the host shares, live beside the chat. The host's own server loads straight from this
// computer for the host in the desktop app, and through the address the host hands out for a guest or a
// browser; a site on the internet loads from its own address for everyone. It reloads when the agent
// changes files. Only the handed-out address carries the bridge, so pointers and picking work there.
import { externalPreview, hostAddress, kindOf, parsePreviewInput, PREVIEW_URL_CHARS, previewInput, previewLabel, safeFrameAddress, type Command, type FeedItem, type PreviewInput, type SessionState } from "@plural/client";

type PreviewView = NonNullable<SessionState["preview"]>;
import { BotIcon, ExternalLinkIcon, GlobeIcon, MonitorIcon, RotateCwIcon, ServerIcon, SmartphoneIcon, TabletIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "~/i18n";
import { BRIDGE_CODE, bridgeScript } from "~/lib/bridge";
import { nextRetry, RETRY_FIRST_MS } from "~/lib/previewRetry";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Skeleton } from "../ui/skeleton";
import { FRAMING_FORBIDDEN, refusalOf } from "~/lib/frameRefusal";
import { PickButton, PickNote, useFrameShare, type RoomShare } from "./frameShare";

type Device = "phone" | "tablet" | "desktop";

const DEVICES: { id: Device; label: string; width: number | null; icon: typeof MonitorIcon }[] = [
  { id: "phone", label: "Phone", width: 390, icon: SmartphoneIcon },
  { id: "tablet", label: "Tablet", width: 820, icon: TabletIcon },
  { id: "desktop", label: "Desktop", width: null, icon: MonitorIcon },
];
const DEVICE_KEY = "plural.desktop.preview.device";
// A burst of edits reloads the page once, a moment after the last one lands.
const RELOAD_MS = 450;

interface PreviewPaneProps {
  preview: PreviewView | null;
  isHost: boolean;
  items: FeedItem[];
  send: (command: Command) => void;
  openPreview: (previewId: string) => Promise<string>;
  room: RoomShare;
}

export function PreviewPane({ preview, isHost, items, send, openPreview, room }: PreviewPaneProps) {
  const [editing, setEditing] = useState(false);
  if (preview === null || editing) {
    return isHost ? <AddressForm current={preview} send={send} onDone={() => setEditing(false)} onCancel={preview ? () => setEditing(false) : undefined} /> : <NoPreview />;
  }
  return <Live key={preview.id} preview={preview} isHost={isHost} items={items} send={send} openPreview={openPreview} room={room} onChange={() => setEditing(true)} />;
}

function Live({ preview, isHost, items, send, openPreview, room, onChange }: Omit<PreviewPaneProps, "preview"> & { preview: PreviewView; onChange: () => void }) {
  // A site is the same address for everyone and is never fetched by the host or the relay.
  const external = externalPreview(preview);
  // shortcut: only a relay serves the handed-out address, so a browser host of a `--local` room gets no
  // preview (nor did the old web); load localhost there if anyone hosts that way.
  const direct = external || (isHost && shell().kind === "desktop");
  // What this person may see and open themselves: the host's own address, or the site's.
  const own = isHost || external ? hostAddress(preview) : null;
  const [address, setAddress] = useState<string | null>(direct ? hostAddress(preview) : null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  // Nothing answers on the host's port: the frame would show an empty page, so say so instead.
  const [down, setDown] = useState(false);
  // A site that did not load in the frame, and Chromium's number for why. Without this the frame
  // is a blank white page: a site that forbids being framed says nothing to the page around it.
  const [refused, setRefused] = useState<number | null>(null);
  const loadingNow = useRef(false);
  loadingNow.current = loading;
  const [device, setDevice] = useState<Device>(() => {
    try {
      const saved = localStorage.getItem(DEVICE_KEY);
      return saved === "phone" || saved === "tablet" || saved === "desktop" ? saved : "desktop";
    } catch {
      return "desktop";
    }
  });
  const pick = (next: Device) => {
    setDevice(next);
    try {
      localStorage.setItem(DEVICE_KEY, next);
    } catch {
      // The size still applies until the window closes.
    }
  };

  useEffect(() => {
    if (direct) return;
    let alive = true;
    setError(null);
    openPreview(preview.id)
      .then((url) => alive && setAddress(url))
      .catch((reason: unknown) => alive && setError(reason instanceof Error ? reason.message : String(reason)));
    return () => {
      alive = false;
    };
  }, [preview.id, direct, openPreview]);

  // Each load first asks the server again past the cache, so the frame shows the page as it is now;
  // on the host's computer a refused connection shows instead of an empty frame.
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    if (address === null) return;
    setLoading(true);
    // Nothing is asked of a site before everyone's frame loads it.
    if (external) {
      setShown(reload);
      return;
    }
    let alive = true;
    // The host asks their own server even when the frame goes through the relay, which answers either way.
    fetch(own ?? address, { mode: "no-cors", cache: "reload" })
      .then(() => {
        if (!alive) return;
        setDown(false);
        setShown(reload);
      })
      .catch(() => {
        if (!alive) return;
        if (isHost) {
          setDown(true);
          setLoading(false);
        } else setShown(reload);
      });
    return () => {
      alive = false;
    };
  }, [address, reload, isHost, external]);

  // The server may only not be up yet (the agent opened the page, then started it, or it is still building):
  // ask again until it answers, and then load the page, with nobody pressing anything.
  useEffect(() => {
    const target = own ?? address;
    if (!down || !isHost || external || target === null) return;
    let alive = true;
    let wait = RETRY_FIRST_MS;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      fetch(target, { mode: "no-cors", cache: "reload" })
        .then(() => {
          if (alive) setReload((value) => value + 1);
        })
        .catch(() => {
          if (!alive) return;
          wait = nextRetry(wait);
          timer = setTimeout(ask, wait);
        });
    };
    timer = setTimeout(ask, wait);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [down, isHost, external, own, address]);

  // Every file the agent changes, and every command it runs, may change the page.
  const edits = useMemo(
    () => items.filter((item) => item.kind === "tool" && item.status === "ok" && (item.diff !== null || ["edit", "write", "bash"].includes(kindOf(item.call.name)))).length,
    [items],
  );
  const lastEdits = useRef(edits);
  useEffect(() => {
    if (edits === lastEdits.current) return;
    lastEdits.current = edits;
    const timer = setTimeout(() => setReload((value) => value + 1), RELOAD_MS);
    return () => clearTimeout(timer);
  }, [edits]);

  const frame = useRef<HTMLIFrameElement>(null);
  // A site on the internet gets nothing of the session; the host's page without the relay has no bridge.
  const origin = direct || address === null ? null : new URL(address).origin;
  const share = useFrameShare(frame, room, { page: preview.path, origin, enabled: origin !== null });
  // What the frame was asked to show is new: whatever the last page did is no longer true of it.
  useEffect(() => setRefused(null), [address, shown]);
  // The main process sees a frame fail; a page from the same site as the preview's is this one.
  useEffect(() => {
    if (address === null) return;
    return shell().onFrameFailed((url, code) => {
      const reason = refusalOf(address, url, code, loadingNow.current);
      if (reason === null) return;
      setRefused(reason);
      setLoading(false);
    });
  }, [address]);
  // The host's loader in the page runs this once per page load; the app's scripts run as they are.
  const loaded = () => {
    setLoading(false);
    if (origin === null) return;
    frame.current?.contentWindow?.postMessage({ from: BRIDGE_CODE, code: bridgeScript(0, true) }, origin);
    share.resend();
  };

  const stage = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const fit = () => setBox({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();
    return () => observer.disconnect();
  }, []);
  const wanted = DEVICES.find((item) => item.id === device)?.width ?? null;
  const inset = wanted === null ? 0 : 24;
  const space = Math.max(0, box.width - inset * 2);
  // A device wider than the pane shrinks to fit, as a browser's device toolbar does.
  const scale = wanted !== null && space > 0 && space < wanted ? space / wanted : 1;
  const frameWidth = wanted ?? box.width;
  const frameHeight = (box.height - inset * 2) / scale;
  const host = previewLabel(preview);
  const opens = address === null ? null : safeFrame(own ?? address);
  const left = wanted === null ? 0 : Math.max(inset, (box.width - frameWidth * scale) / 2);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b px-2.5 py-1.5">
        <div
          className={cn("flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/60 px-2 text-xs text-muted-foreground", external && "ring-1 ring-warning/50 ring-inset")}
          title={external ? `${address ?? host}\n${t("Each person's browser loads this site directly")}` : (own ?? address ?? host)}
        >
          {external ? <GlobeIcon className="size-3.5 shrink-0 text-warning-foreground dark:text-warning" /> : <ServerIcon className="size-3.5 shrink-0" />}
          <span className="truncate">
            {/* A site always shows its own address first: a title alone could pass for another. */}
            {external ? (
              <>
                <span className="text-foreground">{host}</span>
                {preview.title !== host ? <span className="ms-1.5">{preview.title}</span> : null}
              </>
            ) : (
              <>
                <span className="text-foreground">{preview.title}</span>
                {preview.title !== host ? <span className="ms-1.5 tabular-nums">{host}</span> : null}
              </>
            )}
          </span>
        </div>
        <div className="flex items-center rounded-md bg-muted/60 p-0.5" role="radiogroup" aria-label={t("Device width")}>
          {DEVICES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={device === item.id}
              aria-label={t(item.label)}
              title={item.width ? `${t(item.label)} · ${item.width}px` : t(item.label)}
              onClick={() => pick(item.id)}
              className={cn(
                "flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                device === item.id && "bg-background text-foreground shadow-xs",
              )}
            >
              <item.icon className="size-3.5" />
            </button>
          ))}
        </div>
        <Button size="icon-xs" variant="ghost-muted" title={t("Reload")} aria-label={t("Reload")} onClick={() => setReload((value) => value + 1)}>
          <RotateCwIcon />
        </Button>
        {origin !== null && room.canPick ? <PickButton share={share} /> : null}
        <Button size="icon-xs" variant="ghost-muted" title={t("Open in browser")} aria-label={t("Open in browser")} disabled={opens === null || opens === "about:blank"} onClick={() => opens && opens !== "about:blank" && window.open(opens, "_blank", "noopener,noreferrer")}>
          <ExternalLinkIcon />
        </Button>
      </div>
      {external || preview.by_agent ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1 text-2xs">
          {external ? (
            <span className="flex min-w-0 items-center gap-1 font-medium text-warning-foreground dark:text-warning">
              <GlobeIcon className="size-3 shrink-0" />
              <span className="truncate">{t("Everyone sees this site")}</span>
            </span>
          ) : null}
          {preview.by_agent ? (
            <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
              <BotIcon className="size-3 shrink-0" />
              <span className="truncate">{t("Opened by the agent")}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <div ref={stage} className={cn("relative min-h-0 flex-1 overflow-hidden", wanted !== null && "bg-muted/30")} onPointerLeave={share.leave}>
        {error !== null ? (
          <Notice title={t("The preview did not open")} detail={error} />
        ) : refused !== null ? (
          <Notice
            title={refused === FRAMING_FORBIDDEN ? t("This site does not let itself be shown here") : t("The site did not load")}
            detail={refused === FRAMING_FORBIDDEN ? t("It forbids being shown inside another app. Open it in your browser instead.") : t("It did not answer. Check the address, or open it in your browser.")}
            action={
              <div className="flex gap-1.5">
                <Button size="xs" variant="outline" disabled={opens === null} onClick={() => opens !== null && window.open(opens, "_blank", "noopener,noreferrer")}>
                  <ExternalLinkIcon /> {t("Open in browser")}
                </Button>
                <Button size="xs" variant="ghost-muted" onClick={() => setReload((value) => value + 1)}>
                  <RotateCwIcon /> {t("Try again")}
                </Button>
              </div>
            }
          />
        ) : down ? (
          <Notice
            title={t("Nothing answers on {host} yet", { host })}
            detail={isHost ? `${t("Start the dev server, or point the preview at another port.")} ${t("It opens by itself when the server starts.")}` : t("Start the dev server, or point the preview at another port.")}
            action={
              <div className="flex gap-1.5">
                <Button size="xs" variant="outline" onClick={() => setReload((value) => value + 1)}>
                  <RotateCwIcon /> {t("Try again")}
                </Button>
                {isHost ? (
                  <Button size="xs" variant="ghost-muted" onClick={onChange}>
                    {t("Change the address")}
                  </Button>
                ) : null}
              </div>
            }
          />
        ) : address !== null && shown !== null && box.width > 0 ? (
          <div
            className={cn("absolute overflow-hidden bg-white", wanted !== null && "rounded-lg shadow-[0_8px_30px_-12px_rgb(0_0_0/60%)] ring-1 ring-border", share.picking && "ring-2 ring-primary")}
            style={{
              width: frameWidth * scale,
              height: frameHeight * scale,
              left,
              top: inset,
            }}
          >
            <iframe
              key={shown}
              ref={frame}
              title={t("Preview of {title}", { title: preview.title })}
              src={safeFrame(address)}
              sandbox="allow-scripts allow-forms allow-same-origin"
              onLoad={loaded}
              className="origin-top-left border-0 [:root[data-resizing]_&]:pointer-events-none"
              style={{ width: frameWidth, height: frameHeight, transform: scale === 1 ? undefined : `scale(${scale})` }}
            />
          </div>
        ) : null}
        <PickNote share={share} box={stage} frame={{ left, top: inset, scale }} />
        {loading && error === null && !down ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col gap-3 bg-background p-4" aria-busy="true">
            <span className="sr-only" role="status">{t("Loading the preview…")}</span>
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-3.5 w-3/5 rounded-full" />
            <Skeleton className="min-h-0 w-full flex-1 rounded-xl" />
          </div>
        ) : null}
        {loading && error === null && !down ? (
          <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
            <span className="surface-glass flex items-center gap-1.5 rounded-full border border-border/60 px-2.5 py-1 text-2xs text-muted-foreground shadow-sm">
              <Spinner size="sm" /> {t("Loading the page")}
            </span>
          </div>
        ) : null}
      </div>
      {isHost ? (
        <div className="@container flex shrink-0 items-center gap-2 border-t px-3 py-1.5 text-2xs text-muted-foreground">
          {/* A site says so above the page already; a narrow pane keeps the buttons. */}
          {external ? null : <span className="hidden truncate @lg:block">{t("Everyone in the session sees this page. The relay can read it too.")}</span>}
          <span className="grow" />
          <Button size="xs" variant="ghost-muted" onClick={onChange}>
            {t("Change the address")}
          </Button>
          <Button size="xs" variant="ghost-destructive" onClick={() => send({ type: "preview.set", port: null })}>
            <XIcon /> {t("Stop sharing")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const REASONS: Record<Exclude<PreviewInput, { ok: true }>["reason"], string> = {
  empty: "Type a port or an address",
  long: "The address is longer than {max} characters",
  scheme: "Only http and https addresses open in the preview",
  credentials: "An address with a user name or password is not allowed",
  host: "That is not an address",
  port: "A port is a number from 1 to 65535",
};

function AddressForm({ current, send, onDone, onCancel }: { current: PreviewView | null; send: (command: Command) => void; onDone: () => void; onCancel?: () => void }) {
  const [value, setValue] = useState(current ? previewInput(current) : "5173");
  const [tried, setTried] = useState(false);
  const parsed = parsePreviewInput(value);
  const problem = !parsed.ok && (tried || parsed.reason !== "empty") ? t(REASONS[parsed.reason], { max: PREVIEW_URL_CHARS }) : null;
  const share = () => {
    setTried(true);
    if (!parsed.ok) return;
    send(parsed.command);
    onDone();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-10 text-center">
      <span className="mb-4 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground ring-1 ring-border">
        <GlobeIcon className="size-5" />
      </span>
      <h3 className="text-base font-semibold text-balance text-foreground">{t("Show a site in the preview")}</h3>
      <p className="mt-1.5 max-w-sm text-xs text-pretty text-muted-foreground">{t("Enter your dev server's port, or the address of a site. Everyone in the session sees the page.")}</p>
      <form
        className="mt-5 flex w-full max-w-sm items-center gap-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          share();
        }}
      >
        <input
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={t("Port or address")}
          aria-invalid={problem !== null}
          aria-describedby="preview-address-note"
          placeholder="5173 · https://example.com"
          maxLength={PREVIEW_URL_CHARS}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && onCancel) {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
          className={cn(
            "h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring",
            problem !== null && "border-destructive focus-visible:ring-destructive/40",
          )}
        />
        <Button size="sm" type="submit" disabled={!parsed.ok}>
          {t("Show")}
        </Button>
      </form>
      <p id="preview-address-note" role={problem ? "alert" : undefined} className={cn("mt-2 min-h-4 max-w-sm text-2xs text-pretty", problem ? "text-destructive" : parsed.ok && parsed.external ? "font-medium text-warning-foreground dark:text-warning" : "text-muted-foreground")}>
        {problem ?? (parsed.ok && parsed.external ? t("Everyone in the session will see {host}", { host: parsed.label }) : parsed.ok ? parsed.label : "")}
      </p>
      {onCancel ? (
        <Button size="xs" variant="ghost-muted" className="mt-2" onClick={onCancel}>
          {t("Cancel")}
        </Button>
      ) : null}
    </div>
  );
}

function NoPreview() {
  return <Notice title={t("No preview yet")} detail={t("When the host or the agent shares a site, it shows here.")} />;
}

function Notice({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center">
      <p className="text-sm font-medium text-balance text-foreground">{title}</p>
      <p className="max-w-xs text-xs text-pretty text-muted-foreground">{detail}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

/** Only a web page on another origin than the app's may fill the frame: a frame on the app's own
 * origin, or a javascript: address, would reach the app's bridge to this computer. */
function safeFrame(address: string | null): string {
  return safeFrameAddress(address, window.location.origin);
}
