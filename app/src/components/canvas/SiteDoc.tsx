// A site the agent writes, built from its files and shown live. It runs in a sandboxed frame with no way into
// the app; the bridge in it reports the pointer, links, errors and the part of the page someone points at.
import { ArrowLeftIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { bridgeScript } from "~/lib/bridge";
import { buildSite, localTarget, siteEntries, type Site } from "~/lib/site";
import { SITE_SANDBOX } from "~/lib/siteSandbox";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tip } from "../ui/tip";
import { PickButton, PickNote, useFrameShare, type RoomShare } from "./frameShare";

const REBUILD_MS = 250;

export interface SiteDocProps extends RoomShare {
  entry: string;
  site: Site;
}

export function SiteDoc({ entry, site, ...room }: SiteDocProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(entry);
  // `at` grows with each build: a new frame per build, so nothing of the previous page stays.
  const [built, setBuilt] = useState<{ html: string; problems: string[]; at: number } | null>(null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const scrolled = useRef(0);
  const builds = useRef(0);
  const root = entry.includes("/") ? entry.slice(0, entry.lastIndexOf("/")) : "";

  // The page is rebuilt from the files whenever the agent changes one, keeping the scroll.
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () => {
        buildSite(site.files, page, bridgeScript(scrolled.current), root)
          .then((next) => {
            if (!alive) return;
            setBuilt({ ...next, at: ++builds.current });
            setError(null);
          })
          .catch((reason: unknown) => {
            if (alive) setError(reason instanceof Error ? reason.message : String(reason));
          });
      },
      built === null ? 0 : REBUILD_MS,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [site.version, page, reload]);

  const share = useFrameShare(frame, room, {
    page,
    origin: null,
    enabled: true,
    onMessage: (message) => {
      if (message.type === "scroll") scrolled.current = message.y;
      else if (message.type === "navigate") {
        const target = localTarget(page, message.href, root);
        const html = target === null ? null : [target, `${target}/index.html`].find((path) => siteEntries(site.files).includes(path) || site.files.has(path));
        if (html && /\.html?$/.test(html)) {
          scrolled.current = 0;
          share.closeNote();
          setPage(html);
        } else room.onNotice(t("{href} is not a page the agent wrote", { href: message.href }));
      } else if (message.type === "external") room.onNotice(t("The preview does not open other sites: {href}", { href: message.href }));
      else if (message.type === "error") setError(message.message);
    },
  });

  // The frame asks for its page, writes it, then takes the others' pointers.
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      const from = (event.data as { from?: unknown } | null)?.from;
      if (from === "plural-frame-ready" && built !== null) frame.current.contentWindow?.postMessage({ from: "plural-frame-page", html: built.html }, "*");
      else if (from === "plural-frame-written") share.resend();
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  });
  const problems = [...(built?.problems ?? []), ...(error ? [error] : [])];

  return (
    <div ref={box} className="relative min-h-0 flex-1" onPointerLeave={share.leave}>
      {built !== null ? (
        <iframe key={built.at} ref={frame} title={t("Preview of {page}", { page })} sandbox={SITE_SANDBOX} src="./assets/canvas-frame.html" className={cn("size-full border-0 bg-white", share.picking && "ring-2 ring-primary ring-inset")} />
      ) : (
        <p className="px-4 py-6 text-center text-xs text-muted-foreground">{t("Building the page…")}</p>
      )}
      <div className="absolute end-2 top-2 flex items-center gap-1 rounded-lg bg-popover/90 p-0.5 shadow-md ring-1 ring-border backdrop-blur">
        {page !== entry ? (
          <Button size="xs" variant="ghost-muted" onClick={() => setPage(entry)}>
            <ArrowLeftIcon />
            {entry.split("/").pop()}
          </Button>
        ) : null}
        <Tip label={t("Reload the page")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Reload the page")} onClick={() => setReload((value) => value + 1)}>
            <RotateCwIcon />
          </Button>
        </Tip>
        {room.canPick ? <PickButton share={share} /> : null}
      </div>
      <PickNote share={share} box={box} />
      {problems.length > 0 ? (
        <div role="status" className="absolute inset-x-2 bottom-2 rounded-lg bg-popover/95 px-3 py-2 text-xs text-destructive-foreground shadow-md ring-1 ring-destructive/30">
          {problems.slice(0, 3).map((problem) => (
            <div key={problem}>{heard(problem)}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
