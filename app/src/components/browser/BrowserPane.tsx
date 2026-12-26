// The built-in browser in the session's panel (ADR 0065): tabs only this person sees, and beside them the page that
// is shared with everyone, when there is one. The pages themselves are drawn by BrowserLayer over the place kept here.
import { parsePreviewInput, PREVIEW_TITLE_CHARS, PREVIEW_URL_CHARS, type Command, type SessionState } from "@plural/client";
import { ArrowLeftIcon, ArrowRightIcon, BotIcon, CodeXmlIcon, EllipsisIcon, ExternalLinkIcon, GlobeIcon, LockIcon, RotateCwIcon, ServerIcon, UsersIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "~/i18n";
import { nextRetry, RETRY_FIRST_MS } from "~/lib/previewRetry";
import { cn } from "~/lib/utils";
import { addressOf, closeWebTab, goTo, isLocal, openWebTab, pickWebTab, PLACE, PRESSES, reloadTab, sightOf, TABS_MAX, updateTab, useBrowserTabs, viewOf, type WebTab } from "~/session/browser";
import { DevicePicker } from "../canvas/devices";
import { Notice } from "../canvas/PreviewPane";
import { SlotInSight } from "../SessionSlot";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { NewTabButton, TabStrip } from "../ui/tab-strip";
import { Tip } from "../ui/tip";

interface BrowserPaneProps {
  room: string;
  preview: SessionState["preview"];
  send: (command: Command) => void;
  /** The page everyone sees. */
  shared: (openInTab: (url: string) => void) => ReactNode;
  /** The last tab closed, and nothing is shared. */
  onEmpty: () => void;
}

export function BrowserPane({ room, preview, send, shared, onEmpty }: BrowserPaneProps) {
  const { tabs, picked } = useBrowserTabs(room);
  const inSight = useContext(SlotInSight);
  const sharing = preview != null;
  const tab = tabs.find((item) => item.id === picked) ?? null;
  const onShared = sharing && tab === null;
  const field = useRef<HTMLInputElement>(null);

  // Opened with nothing in it, it has a new tab.
  const had = useRef(false);
  if (tabs.length > 0 || sharing) had.current = true;
  const empty = tabs.length === 0 && !sharing;
  useEffect(() => {
    if (!empty) return;
    if (had.current) onEmpty();
    else openWebTab(room);
  }, [empty]);
  // What was picked is gone: the page everyone sees no longer is.
  useEffect(() => {
    if (tab === null && !sharing && tabs.length > 0) pickWebTab(room, tabs.at(-1)!.id);
  }, [tab === null, sharing, tabs.length]);
  useLayoutEffect(() => {
    sightOf(room, inSight && tab !== null);
    return () => sightOf(room, false);
  }, [room, inSight, tab === null]);

  const now = useRef({ tab, tabs });
  now.current = { tab, tabs };
  const doKey = (code: string): boolean => {
    const { tab } = now.current;
    if (code === "KeyT") openWebTab(room);
    else if (tab === null) return false;
    else if (code === "KeyW") closeWebTab(room, tab.id);
    else if (code === "KeyR") reloadTab(room, tab.id);
    else if (code === "KeyL") {
      field.current?.focus();
      field.current?.select();
    } else if (code === "BracketLeft") viewOf(room, tab.id)?.goBack();
    else if (code === "BracketRight") viewOf(room, tab.id)?.goForward();
    else return false;
    return true;
  };
  useEffect(() => {
    const heard = (event: Event) => {
      const { detail } = event as CustomEvent<{ room: string; press: { key: string; code: string; meta: boolean; control: boolean; alt: boolean; shift: boolean } }>;
      if (detail.room !== room) return;
      const { press } = detail;
      if (!press.alt && !press.shift && doKey(press.code)) return;
      // The app's own keys go on working while a page has the keyboard.
      if (press.shift || press.code === "Backquote" || press.code === "KeyI") window.dispatchEvent(new KeyboardEvent("keydown", { key: press.key, code: press.code, metaKey: press.meta, ctrlKey: press.control, altKey: press.alt, shiftKey: press.shift, cancelable: true }));
    };
    PRESSES.addEventListener("press", heard);
    return () => PRESSES.removeEventListener("press", heard);
  }, [room]);

  const title = (item: WebTab) => (item.title !== "" ? item.title : item.url === "" ? t("New tab") : hostOf(item.url));
  return (
    <div
      className="@container/browser flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || !doKey(event.code)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 px-2.5">
        <TabStrip
          label={t("Pages")}
          picked={onShared ? "shared" : String(picked)}
          onPick={(id) => pickWebTab(room, id === "shared" ? "shared" : Number(id))}
          onClose={(id) => closeWebTab(room, Number(id))}
          tabs={[
            ...(sharing ? [{ id: "shared", title: preview.title, hint: t("Everyone in the session sees this page"), icon: <UsersIcon className="size-3.5 shrink-0" />, fixed: true }] : []),
            ...tabs.map((item) => ({ id: String(item.id), title: title(item), hint: item.url, icon: <TabIcon tab={item} /> })),
          ]}
        >
          <NewTabButton label={t("New tab")} disabled={tabs.length >= TABS_MAX} onClick={() => openWebTab(room)} />
        </TabStrip>
        <span className="grow" />
        {tab !== null && tab.src !== "" ? (
          <Tip label={tab.jar === "work" ? t("Nobody else in the session sees this tab. The agent can look at it and use it.") : t("Nobody else in the session sees this tab, and the agent cannot look at it or use it.")}>
            <span className="flex h-5 shrink-0 items-center gap-1 rounded-md bg-foreground/8 px-1.5 text-2xs font-medium text-muted-foreground">
              {tab.jar === "work" ? <BotIcon className="size-3" /> : <LockIcon className="size-3" />} {tab.jar === "work" ? t("you and the agent") : t("only you")}
            </span>
          </Tip>
        ) : null}
      </div>
      {onShared ? shared((url) => openWebTab(room, url)) : tab === null ? null : <OneTab key={tab.id} room={room} tab={tab} field={field} send={send} />}
    </div>
  );
}

function TabIcon({ tab }: { tab: WebTab }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (tab.busy) return <BotIcon className="size-3.5 shrink-0 animate-pulse text-primary" aria-label={t("The agent is working here")} />;
  if (tab.loading) return <Spinner size="xs" className="shrink-0" />;
  if (tab.icon !== null && tab.icon !== broken) return <img src={tab.icon} alt="" referrerPolicy="no-referrer" className="size-3.5 shrink-0 rounded-[3px]" onError={() => setBroken(tab.icon)} />;
  return tab.url !== "" && isLocal(tab.url) ? <ServerIcon className="size-3.5 shrink-0" /> : <GlobeIcon className="size-3.5 shrink-0" />;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function OneTab({ room, tab, field, send }: { room: string; tab: WebTab; field: React.RefObject<HTMLInputElement | null>; send: (command: Command) => void }) {
  const blank = tab.src === "";
  const share = blank || tab.failed !== null ? null : parsePreviewInput(tab.url);
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b px-2.5 pb-1.5">
        <Tip label={t("Back")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Back")} disabled={!tab.back} onClick={() => viewOf(room, tab.id)?.goBack()}>
            <ArrowLeftIcon />
          </Button>
        </Tip>
        <Tip label={t("Forward")}>
          <Button size="icon-xs" variant="ghost-muted" aria-label={t("Forward")} disabled={!tab.forward} onClick={() => viewOf(room, tab.id)?.goForward()}>
            <ArrowRightIcon />
          </Button>
        </Tip>
        {tab.loading ? (
          <Tip label={t("Stop loading")}>
            <Button size="icon-xs" variant="ghost-muted" aria-label={t("Stop loading")} onClick={() => viewOf(room, tab.id)?.stop()}>
              <XIcon />
            </Button>
          </Tip>
        ) : (
          <Tip label={t("Reload")}>
            <Button size="icon-xs" variant="ghost-muted" aria-label={t("Reload")} disabled={blank} onClick={() => reloadTab(room, tab.id)}>
              <RotateCwIcon />
            </Button>
          </Tip>
        )}
        <Address url={tab.url} field={field} onGo={(url) => goTo(room, tab.id, url)} />
        <span className="hidden @md/browser:block">
          <DevicePicker device={tab.device} onPick={(device) => updateTab(room, tab.id, { device })} />
        </span>
        <Tip label={share?.ok === true && share.external ? t("Everyone opens this address in their own app. Your sign-in stays with you.") : t("Everyone in the session sees the page")}>
          <Button size="xs" variant="ghost-muted" disabled={share?.ok !== true} aria-label={t("Show to everyone")} onClick={() => share?.ok === true && send({ ...share.command, ...(tab.title === "" ? {} : { title: tab.title.slice(0, PREVIEW_TITLE_CHARS) }) })}>
            <UsersIcon /> <span className="hidden @xl/browser:inline">{t("Show to everyone")}</span>
          </Button>
        </Tip>
        <Menu>
          <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label={t("More")} disabled={blank} />}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => window.open(tab.url, "_blank", "noopener,noreferrer")}>
              <ExternalLinkIcon /> {t("Open in browser")}
            </MenuItem>
            <MenuItem onClick={() => viewOf(room, tab.id)?.openDevTools()}>
              <CodeXmlIcon /> {t("Developer tools")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {blank ? (
        <Notice title={t("Open a page")} detail={t("Type a port, an address or words to search for. Only you see the page until you show it to everyone.")} />
      ) : tab.failed !== null ? (
        <Failed room={room} tab={tab} code={tab.failed} />
      ) : (
        <div className="min-h-0 flex-1" style={{ anchorName: PLACE } as CSSProperties} />
      )}
    </>
  );
}

function Address({ url, field, onGo }: { url: string; field: React.RefObject<HTMLInputElement | null>; onGo: (url: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  // Where the page goes shows in the field, but never over what is being typed.
  const shown = typed ?? url;
  return (
    <form
      className="min-w-0 flex-1"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const next = addressOf(shown);
        setWrong(next === null);
        if (next === null) return;
        setTyped(null);
        field.current?.blur();
        onGo(next);
      }}
    >
      <input
        ref={field}
        autoFocus={url === ""}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={t("Address")}
        aria-invalid={wrong}
        title={wrong ? t("Only http and https addresses open here, without a name and password in them") : undefined}
        placeholder={t("5173, an address or a search")}
        maxLength={PREVIEW_URL_CHARS}
        value={shown}
        onFocus={(event) => event.target.select()}
        onBlur={() => typed === url && setTyped(null)}
        onChange={(event) => {
          setTyped(event.target.value);
          setWrong(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || typed === null) return;
          event.preventDefault();
          event.stopPropagation();
          setTyped(null);
          setWrong(false);
        }}
        className={cn("h-7 w-full min-w-0 truncate rounded-md bg-muted/60 px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring", wrong && "ring-2 ring-destructive/60")}
      />
    </form>
  );
}

function Failed({ room, tab, code }: { room: string; tab: WebTab; code: number }) {
  const local = isLocal(tab.url);
  const gone = code === -1;
  // The server may only be starting: the page opens by itself once it answers.
  useEffect(() => {
    if (!local || gone) return;
    let wait = RETRY_FIRST_MS;
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const ask = () => {
      fetch(tab.url, { mode: "no-cors", cache: "reload" }).then(
        () => alive && reloadTab(room, tab.id),
        () => {
          if (!alive) return;
          wait = nextRetry(wait);
          timer = setTimeout(ask, wait);
        },
      );
    };
    timer = setTimeout(ask, wait);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [tab.url, code]);
  return (
    <Notice
      title={gone ? t("The page crashed") : local ? t("Nothing answers on {host} yet", { host: hostOf(tab.url) }) : t("The site did not load")}
      detail={gone ? t("Load it again to go on.") : local ? t("It opens by itself when the server starts.") : t("It did not answer. Check the address, or open it in your browser.")}
      action={
        <div className="flex gap-1.5">
          <Button size="xs" variant="outline" onClick={() => reloadTab(room, tab.id)}>
            <RotateCwIcon /> {t("Try again")}
          </Button>
          {local ? null : (
            <Button size="xs" variant="ghost-muted" onClick={() => window.open(tab.url, "_blank", "noopener,noreferrer")}>
              <ExternalLinkIcon /> {t("Open in browser")}
            </Button>
          )}
        </div>
      }
    />
  );
}
