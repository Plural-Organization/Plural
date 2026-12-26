// Every page of the built-in browser, drawn in one place of the app (ADR 0065). A page starts over when its element
// moves in the document or is taken out, so the elements stay here, and the one in sight is laid over the place the
// panel keeps for it. A page is a `<webview>`: it is drawn with the app, so menus and dialogs go over it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { closeWebTab, dropTabs, heardFromPage, keepView, PRESSES, PLACE, tabsOf, updateTab, useAllTabs, useInSight, type View, type WebTab } from "~/session/browser";
import { fitted } from "../canvas/devices";

// A session that is started again, or moved, comes back in less: its tabs wait for it as its terminals do.
const AWAY_MS = 20_000;
// What a page nobody sees is laid out in.
const ASLEEP = { width: 1280, height: 800 };

export function BrowserLayer({ rooms }: { rooms: string[] }) {
  const all = useAllTabs();
  const inSight = useInSight();
  useEffect(
    () =>
      shell().onBrowser((said) => {
        const from = heardFromPage(said);
        if (from !== null && said.type === "key") PRESSES.dispatchEvent(new CustomEvent("press", { detail: { ...from, press: said.press } }));
      }),
    [],
  );
  const here = rooms.join(" ");
  useEffect(() => {
    const timer = setTimeout(() => all.forEach(([room]) => !rooms.includes(room) && dropTabs(room)), AWAY_MS);
    return () => clearTimeout(timer);
  }, [here]);
  return (
    <>
      {all.flatMap(([room, { tabs, picked }]) =>
        tabs.filter((tab) => tab.src !== "").map((tab) => <Page key={`${room}/${tab.id}/${tab.made}`} room={room} tab={tab} seen={inSight === room && picked === tab.id && tab.failed === null} />),
      )}
    </>
  );
}

function Page({ room, tab, seen }: { room: string; tab: WebTab; seen: boolean }) {
  const { id, jar, device } = tab;
  const place = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(ASLEEP);
  // Made with one address; where it goes from there is asked of the page itself.
  const [src] = useState(tab.src);
  useLayoutEffect(() => {
    const element = place.current!;
    const measure = () => element.clientWidth > 0 && setBox({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [seen]);

  const listen = useCallback((element: HTMLElement | null) => {
    if (element === null) return keepView(room, id, null);
    const view = element as View;
    const on = (name: string, heard: (event: Event & Record<string, never>) => void) => view.addEventListener(name, heard as EventListener);
    const update = (part: Partial<WebTab>) => updateTab(room, id, part);
    const moved = () => update({ back: view.canGoBack(), forward: view.canGoForward() });
    on("did-attach", () => keepView(room, id, view, view.getWebContentsId()));
    on("did-start-loading", () => update({ loading: true }));
    on("did-stop-loading", () => update({ loading: false }));
    on("page-title-updated", ({ title }) => update({ title }));
    on("page-favicon-updated", ({ favicons }) => update({ icon: (favicons as string[])[0] ?? null }));
    on("did-navigate", ({ url }) => {
      // Loaded again, a page with the same name does not tell it anew.
      const again = tabsOf(room).tabs.find((item) => item.id === id)?.shown === url;
      update({ url, shown: url, failed: null, ...(again ? {} : { icon: null, title: "" }) });
      moved();
    });
    on("did-navigate-in-page", ({ url, isMainFrame }) => {
      if (!isMainFrame) return;
      update({ url });
      moved();
    });
    on("did-fail-load", ({ errorCode, isMainFrame }) => {
      if (isMainFrame && errorCode !== -3) update({ failed: errorCode, loading: false });
    });
    // A window that signs in closes itself when it is done.
    on("close", () => closeWebTab(room, id));
    on("render-process-gone", () => update({ failed: -1, loading: false }));
  }, []);

  const fit = fitted(device, box);
  const style: CSSProperties = seen
    ? ({ positionAnchor: PLACE, top: "anchor(top)", left: "anchor(left)", width: "anchor-size(width)", height: "anchor-size(height)" } as CSSProperties)
    : { top: 0, left: 0, ...ASLEEP };
  const view = { ref: listen, src, partition: jar === "own" ? "persist:plural-browser" : `plural-work-${room}`, allowpopups: "true" } as object;
  return (
    <div
      ref={place}
      aria-hidden={!seen || undefined}
      data-browser-page={id}
      // Drawn under the app and all but clear, a page can still be photographed for the agent.
      className={cn("fixed overflow-hidden [:root[data-resizing]_&]:pointer-events-none", seen ? "z-10" : "pointer-events-none -z-10", !seen && (tab.awake ? "opacity-[0.01]" : "invisible"), fit.framed && "bg-muted/30")}
      style={style}
    >
      <div className={cn("absolute overflow-hidden bg-white", fit.framed && "rounded-lg shadow-[0_8px_30px_-12px_rgb(0_0_0/60%)] ring-1 ring-border")} style={{ left: fit.left, top: fit.top, width: fit.width * fit.scale, height: fit.height * fit.scale }}>
        <webview {...view} style={{ display: "flex", width: fit.width, height: fit.height, transformOrigin: "top left", transform: fit.scale === 1 ? undefined : `scale(${fit.scale})` }} />
        {tab.touch !== null ? (
          <span key={tab.touch.key} aria-hidden className="pointer-events-none absolute size-7 -translate-1/2 animate-ping rounded-full bg-primary/50 ring-2 ring-primary [animation-iteration-count:1] [animation-fill-mode:forwards]" style={{ left: tab.touch.x * fit.scale, top: tab.touch.y * fit.scale }} />
        ) : null}
      </div>
    </div>
  );
}
