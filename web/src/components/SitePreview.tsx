import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowSquareOut, Globe, HardDrives, Robot } from "@phosphor-icons/react";
import { hostAddress, parsePreviewInput, PREVIEW_URL_CHARS, previewInput, previewLabel, safeFrameAddress, type BoardCursor, type Command, type PreviewInput, type PreviewSet, type PreviewView } from "@plural/client";
import { BRIDGE_CODE, bridgeScript, readFrame, TO_FRAME, type PickedComponent, type ToFrame } from "../lib/bridge";
import { colorFor } from "../lib/colors";
import { componentPrompt } from "../lib/quote";
import { buildSite, localTarget, siteEntries, type Site } from "../lib/site";
import { cx } from "../lib/cx";
import type { Pointer } from "./Board";
import styles from "./SitePreview.module.css";

// The pointer goes out at most this often, like on the board: the relay allows a guest 20 messages a second.
const CURSOR_MS = 100;
const REBUILD_MS = 250;
const NOTE_WIDTH = 320;
const NOTE_HEIGHT = 120;

interface SitePreviewProps {
  entry: string;
  // What the host shares: their own server, from the link the host hands out, or a site, which
  // loads from its own address. The host may point it elsewhere.
  remote?: { id: string; open: (previewId: string) => Promise<string>; preview?: PreviewView; onChange?: (command: PreviewSet) => void };
  site: Site;
  pointers: Pointer[];
  // My own pointer as the host sent it back.
  echo: BoardCursor | undefined;
  canPick: boolean;
  sendPresence: (command: Command) => boolean;
  onAsk: (text: string) => void;
  onNotice: (text: string) => void;
}

export function SitePreview({ entry, remote, site, pointers, echo, canPick, sendPresence, onAsk, onNotice }: SitePreviewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(entry);
  const [built, setBuilt] = useState<{ html: string; problems: string[] } | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<PickedComponent | null>(null);
  const [note, setNote] = useState("");
  const scrolled = useRef(0);
  const root = entry.includes("/") ? entry.slice(0, entry.lastIndexOf("/")) : "";
  // A site on the internet gets nothing of the session: no bridge, no names, and its messages are not read.
  const shownSite = remote?.preview?.url ?? null;
  const external = shownSite !== null;

  useEffect(() => {
    setPage(entry);
    scrolled.current = 0;
  }, [entry]);

  useEffect(() => {
    if (!remote) return;
    let alive = true;
    setError(null);
    if (shownSite !== null) {
      setAddress(shownSite);
      return;
    }
    remote.open(remote.id).then((url) => alive && setAddress(url)).catch((reason: unknown) => {
      if (alive) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      alive = false;
    };
  }, [remote?.id, remote?.open, shownSite]);

  // The page is rebuilt from the files whenever the agent changes one, keeping the scroll.
  useEffect(() => {
    if (remote) return;
    let alive = true;
    const timer = setTimeout(() => {
      void buildSite(site.files, page, bridgeScript(scrolled.current), root).then((next) => {
        if (alive) {
          setBuilt(next);
          setError(null);
        }
      }).catch((reason: unknown) => {
        if (alive) setError(reason instanceof Error ? reason.message : String(reason));
      });
    }, built === null ? 0 : REBUILD_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [site.version, page, reload, remote?.id]);

  // The host's loader in the page runs this once per page load; the app's scripts run as they are.
  const bridge = () => {
    if (external) return;
    if (address !== null) frame.current?.contentWindow?.postMessage({ from: BRIDGE_CODE, code: bridgeScript(0, true) }, new URL(address).origin);
    resend();
  };

  // A live page can go to other sites, which must not get the names on the pointers.
  const tell = (message: ToFrame) => external || frame.current?.contentWindow?.postMessage({ from: TO_FRAME, ...message }, address === null ? "*" : new URL(address).origin);

  const cursors = JSON.stringify(pointers.map(({ id, name, cursor }) => ({ id, name, color: colorFor(id), x: cursor.x, y: cursor.y })));
  const resend = () => {
    tell({ type: "cursors", list: JSON.parse(cursors) });
    tell({ type: "pick", on: picking });
  };
  useEffect(resend, [cursors, picking]);

  // My own pointer, at most every CURSOR_MS and always ending on where it last was.
  const queued = useRef<BoardCursor | null | undefined>(undefined);
  const sentAt = useRef(0);
  const pointed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    timer.current = null;
    if (queued.current !== undefined) {
      pointed.current ||= queued.current !== null;
      sendPresence({ type: "presence.cursor", cursor: queued.current });
      sentAt.current = Date.now();
      queued.current = undefined;
    }
  };
  // A host older than the preview drops the surface and would put this pointer on everyone's board.
  // Only an echo that follows a pointer sent from here tells; one left from the board does not.
  const unknown = useRef(false);
  useEffect(() => {
    if (pointed.current && echo && echo.surface !== "preview" && !unknown.current) {
      unknown.current = true;
      sendPresence({ type: "presence.cursor", cursor: null });
    }
  }, [echo]);
  const share = (cursor: BoardCursor | null) => {
    if (unknown.current) {
      return;
    }
    queued.current = cursor;
    if (timer.current === null) {
      timer.current = setTimeout(flush, Math.max(0, CURSOR_MS - (Date.now() - sentAt.current)));
    }
  };
  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
      sendPresence({ type: "presence.cursor", cursor: null });
    },
    [],
  );

  const closeNote = () => {
    setPicked(null);
    setNote("");
    tell({ type: "unmark" });
  };

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (external || event.source !== frame.current?.contentWindow) {
        return;
      }
      const message = readFrame(event.data);
      if (message === null) {
        return;
      }
      switch (message.type) {
        case "cursor":
          share(message.x === null ? null : { x: round(message.x), y: round(message.y), ink: false, color: null, width: null, surface: "preview" });
          break;
        case "scroll":
          scrolled.current = message.y;
          break;
        case "picked":
          if (canPick) {
            setPicked(message.component);
            setPicking(false);
          }
          break;
        case "pick-cancel":
          setPicking(false);
          break;
        case "navigate": {
          const target = localTarget(page, message.href, root);
          const html = target === null ? null : [target, `${target}/index.html`].find((path) => siteEntries(site.files).includes(path) || site.files.has(path));
          if (html && /\.html?$/.test(html)) {
            scrolled.current = 0;
            closeNote();
            setPage(html);
          } else {
            onNotice(`${message.href} is not a page the agent wrote`);
          }
          break;
        }
        case "external":
          onNotice(`the preview does not open other sites: ${message.href}`);
          break;
        case "error":
          setError(message.message);
          break;
      }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [page, site, canPick, remote?.id, external]);

  const send = () => {
    if (picked === null || note.trim() === "") {
      return;
    }
    onAsk(componentPrompt(page, picked, note));
    closeNote();
  };

  const width = box.current?.clientWidth ?? 600;
  const height = box.current?.clientHeight ?? 600;
  const below = picked !== null && picked.rect.bottom + 8 + NOTE_HEIGHT <= height;
  const notePlace: CSSProperties | undefined =
    picked === null
      ? undefined
      : {
          left: Math.max(8, Math.min(width - NOTE_WIDTH - 8, picked.rect.left)),
          top: below ? Math.max(8, picked.rect.bottom + 8) : Math.max(8, Math.min(height - NOTE_HEIGHT - 8, picked.rect.top - NOTE_HEIGHT - 8)),
        };
  const problems = [...(built?.problems ?? []), ...(error ? [error] : [])];

  return (
    <div className={styles.preview}>
      {remote?.preview ? <AddressBar key={remote.preview.id} preview={remote.preview} address={address} onChange={remote.onChange} /> : null}
    <div className={styles.stage} ref={box} onPointerLeave={() => share(null)}>
      {remote ? (
        address !== null ? (
          external ? (
            <iframe
              key={reload}
              ref={frame}
              className={styles.frame}
              title={`Site preview: ${previewLabel(remote.preview!)}`}
              sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
              referrerPolicy="no-referrer"
              src={safeFrameAddress(address, window.location.origin)}
            />
          ) : (
            <iframe
              key={reload}
              ref={frame}
              className={cx(styles.frame, picking && styles.picking)}
              title="Shared server preview"
              sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-downloads"
              src={address}
              onLoad={bridge}
            />
          )
        ) : (
          <div className={styles.loading}>opening the shared server…</div>
        )
      ) : built !== null ? (
        <iframe
          ref={frame}
          className={cx(styles.frame, picking && styles.picking)}
          title={`Preview of ${page}`}
          sandbox="allow-scripts allow-forms"
          srcDoc={built.html}
          onLoad={resend}
        />
      ) : (
        <div className={styles.loading}>building the page…</div>
      )}
      <div className={styles.tools}>
        {page !== entry ? (
          <button className="btn small ghost" type="button" onClick={() => setPage(entry)} title={`Back to ${entry}`}>
            ← {entry.split("/").pop()}
          </button>
        ) : null}
        <button className="btn small ghost" type="button" onClick={() => setReload((value) => value + 1)} aria-label="Reload the page" title="Reload the page">
          ↻
        </button>
        {canPick && !external ? (
          <button
            className={cx("btn small", !picking && "ghost", picking && styles.on)}
            type="button"
            aria-pressed={picking}
            onClick={() => {
              closeNote();
              setPicking((value) => !value);
            }}
            title="Point at a part of the page to ask the agent about it"
          >
            {picking ? "click a component · esc" : "◎ pick"}
          </button>
        ) : null}
      </div>
      {picked !== null ? (
        <form
          className={styles.note}
          style={notePlace}
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <code className={styles.what} title={picked.selector}>
            {picked.selector || picked.tag}
          </code>
          <textarea
            autoFocus
            rows={2}
            value={note}
            placeholder="What should the agent change here?"
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeNote();
              } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
          />
          <div className={styles.noteBar}>
            <button className="btn small ghost" type="button" onClick={closeNote}>
              cancel
            </button>
            <button className="btn small" type="submit" disabled={note.trim() === ""}>
              send to agent
            </button>
          </div>
        </form>
      ) : null}
      {problems.length > 0 ? (
        <div className={styles.problems} role="status">
          {problems.slice(0, 3).map((problem) => (
            <div key={problem}>{problem}</div>
          ))}
        </div>
      ) : null}
    </div>
    </div>
  );
}

const REASONS: Record<Exclude<PreviewInput, { ok: true }>["reason"], string> = {
  empty: "type a port or an address",
  long: `the address is longer than ${PREVIEW_URL_CHARS} characters`,
  scheme: "only http and https addresses open in the preview",
  credentials: "an address with a user name or password is refused",
  host: "that is not an address",
  port: "a port is 1 to 65535",
};

function AddressBar({ preview, address, onChange }: { preview: PreviewView; address: string | null; onChange?: (command: PreviewSet) => void }) {
  const external = preview.url !== null;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(() => previewInput(preview));
  const [tried, setTried] = useState(false);
  const parsed = parsePreviewInput(value);
  const problem = editing && !parsed.ok && (tried || parsed.reason !== "empty") ? REASONS[parsed.reason] : null;
  const opens = external ? preview.url : address;
  if (editing && onChange) {
    return (
      <form
        className={styles.bar}
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (!parsed.ok) return;
          onChange(parsed.command);
          setEditing(false);
        }}
      >
        <label className={cx(styles.field, problem && styles.invalid)}>
          <input
            autoFocus
            aria-label="Port or address"
            value={value}
            maxLength={PREVIEW_URL_CHARS}
            spellCheck={false}
            placeholder="5173, localhost:3000/docs or https://example.com"
            aria-invalid={problem !== null}
            aria-describedby={problem ? "preview-address-problem" : undefined}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setEditing(false);
              }
            }}
          />
        </label>
        <button className="btn small primary" type="submit" disabled={!parsed.ok}>
          {parsed.ok && parsed.external ? "show this site" : "show"}
        </button>
        <button className="btn small ghost" type="button" onClick={() => setEditing(false)}>
          cancel
        </button>
        {problem ? (
          <span id="preview-address-problem" className={styles.problem} role="alert">
            {problem}
          </span>
        ) : parsed.ok && parsed.external ? (
          <span className={styles.hint}>everyone in the session will see {parsed.label}</span>
        ) : null}
      </form>
    );
  }
  return (
    <div className={styles.bar}>
      <span className={cx(styles.origin, external && styles.external)} title={hostAddress(preview)}>
        {external ? <Globe size={14} aria-hidden /> : <HardDrives size={14} aria-hidden />}
        <span className={styles.address}>{previewLabel(preview)}</span>
      </span>
      {external ? <span className={cx(styles.badge, styles.warnBadge)}>Everyone sees this site</span> : null}
      {preview.by_agent ? (
        <span className={styles.badge}>
          <Robot size={12} aria-hidden /> Opened by the agent
        </span>
      ) : null}
      <span className={styles.grow} />
      {onChange ? (
        <button className="btn small ghost" type="button" onClick={() => setEditing(true)}>
          change
        </button>
      ) : null}
      {opens ? (
        <a className="btn small ghost" href={opens} target="_blank" rel="noopener noreferrer" title={opens}>
          Open in browser <ArrowSquareOut size={12} aria-hidden />
        </a>
      ) : null}
    </div>
  );
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;
