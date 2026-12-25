// What an organization and a channel know (ADR 0027), as a notebook: a tree of pages down the left,
// the open page on the right, written in place and saved as you type. Every page says who wrote it
// and where it came from, and keeps its versions, so nothing in the context is a mystery.
import type { Editor } from "@tiptap/react";
import { ListSkeleton } from "../ui/skeleton";
import { DialogSheet } from "~/components/ui/dialog";
import { ArchiveIcon, ArchiveRestoreIcon, BookOpenIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, FileTextIcon, HashIcon, HistoryIcon, InboxIcon, PinIcon, PinOffIcon, PlusIcon, SearchIcon, SendIcon, SmileIcon, Trash2Icon, XIcon } from "lucide-react";
import { ConfirmDelete } from "../ConfirmDelete";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { flushSync } from "react-dom";
import type { ChatMessage, ContextChange, ContextEntry, ContextRevision, HubChannel } from "@plural/client";
import { lang, t } from "~/i18n";
import { useOpened } from "~/lib/analytics";
import { cn } from "~/lib/utils";
import { usePhoneBack } from "~/lib/device";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { changedMeanwhile, dropPage, pageDraft, pageKey, savePage, usePageDraft, writePage, type PageText } from "~/state/pageDrafts";
import { between, idempotency, pageFrom, pageTree, PINNED_MAX, pinnedSize, trail, useContextEntries, useContextHistory, useContextSearch, type ContextScope, type PageNode } from "~/state/knowledge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { PageEditor } from "./context/PageEditor";

const when = (iso: string): string => new Date(iso).toLocaleString(lang(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const titled = (entry: { title: string }): string => entry.title.trim() || t("Untitled");
const ICONS = ["📄", "📌", "📘", "📗", "📙", "🧭", "🗺️", "🧠", "💡", "✅", "⚖️", "🔑", "🔒", "🛠️", "⚙️", "🧪", "🐛", "🚀", "📦", "🗄️", "🌐", "📈", "💬", "👥", "🏷️", "📅", "⏱️", "⚠️", "❤️", "⭐"];
// Typing is sent this long after the last key, and again this long after a hub that did not answer.
const QUIET_MS = 700;
const RETRY_MS = 10_000;

export interface ContextPanelProps {
  organization: { id: string; name: string };
  /** The channel it was opened from; the organization's own context when null. */
  channel: HubChannel | null;
  /** Bumped by the event stream when anything in the context changes. */
  version: number;
  me: string;
  /** Owner or admin of the organization. */
  manages: boolean;
  nameOf: (account: string) => string;
  /** A chat message to make a page of the channel's context from, opened at once. */
  from?: ChatMessage | null;
  onClose: () => void;
}

type Shelf = "pages" | "proposed" | "archived";
type Open = { kind: "page"; id: string; fresh?: boolean } | { kind: "draft" } | null;

export function ContextPanel({ organization, channel, version, me, manages, nameOf, from = null, onClose }: ContextPanelProps) {
  useOpened("context");
  const [onChannel, setOnChannel] = useState(channel !== null);
  const scope: ContextScope = onChannel && channel ? { channel: channel.id } : { organization: organization.id };
  const [shelf, setShelf] = useState<Shelf>("pages");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Open>(null);
  usePhoneBack(open !== null, () => setOpen(null));
  const [asked, setAsked] = useState(0);
  const [mine, setMine] = useState<Map<string, ContextEntry>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const seen = version + asked;
  const active = useContextEntries(scope, "active", seen);
  const proposed = useContextEntries(scope, "proposed", seen);
  const archived = useContextEntries(scope, "archived", seen);
  const found = useContextSearch(organization.id, onChannel && channel ? channel.id : null, query, seen);
  // The organization's context is written by owners and admins; a channel's by anyone in it.
  const writes = onChannel || manages;

  // What this person just saved shows at once, until the hub's list catches up with it.
  const fresh = useCallback(
    (items: ContextEntry[] | null) =>
      items?.map((entry) => {
        const saved = mine.get(entry.id);
        return saved && saved.updated_at >= entry.updated_at ? saved : entry;
      }) ?? null,
    [mine],
  );
  const pages = useMemo(() => fresh(active.items), [fresh, active.items]);
  const waiting = useMemo(() => fresh(proposed.items), [fresh, proposed.items]);
  const away = useMemo(() => fresh(archived.items), [fresh, archived.items]);
  const listed = useMemo(() => [...(pages ?? []), ...(waiting ?? []), ...(away ?? [])], [pages, waiting, away]);
  const current = open?.kind === "page" ? (listed.find((entry) => entry.id === open.id) ?? found.hits?.find((hit) => hit.entry.id === open.id)?.entry ?? mine.get(open.id) ?? null) : null;
  const pinned = pinnedSize(pages ?? []);

  const saved = useCallback((entry: ContextEntry) => {
    setMine((was) => new Map(was).set(entry.id, entry));
  }, []);
  const refresh = () => setAsked((count) => count + 1);

  // Escape in a field or the page being written stays there; elsewhere it closes Pages.
  const escape = () => document.activeElement?.closest("input, textarea, [contenteditable=true]") == null;
  useEffect(() => {
    setOpen(null);
    setShelf("pages");
    setQuery("");
  }, [onChannel]);
  // Opened from a message: it becomes a page of the channel, once, and opens to be tidied up.
  const made = useRef<string | null>(null);
  useEffect(() => {
    if (!from || !channel || made.current === from.id) return;
    made.current = from.id;
    const { title, body } = pageFrom(from);
    hub()
      .addContext({ channel: channel.id }, { title, body, source: { message_id: from.id, room_id: null, by: "person" } }, idempotency())
      .then(
        (page) => {
          saved(page);
          setOpen({ kind: "page", id: page.id, fresh: true });
          refresh();
        },
        (error: unknown) => setProblem(reason(error)),
      );
  }, [from, channel, saved]);

  async function create(parent: string | null) {
    setProblem(null);
    if (!writes) {
      setOpen({ kind: "draft" });
      return;
    }
    try {
      const made = await hub().addContext(scope, { parentId: parent }, idempotency());
      saved(made);
      setShelf("pages");
      setQuery("");
      setOpen({ kind: "page", id: made.id, fresh: true });
      refresh();
    } catch (error) {
      setProblem(reason(error));
    }
  }

  async function change(entry: ContextEntry, update: ContextChange) {
    setProblem(null);
    try {
      saved(await hub().changeContext(entry.id, update));
      refresh();
    } catch (error) {
      setProblem(reason(error));
    }
  }

  const openId = open?.kind === "page" ? open.id : null;
  // Who puts a page away may delete it: its author or an admin; the organization's, admins only.
  const may = useCallback((entry: ContextEntry) => (entry.channel_id === null ? manages : entry.created_by === me || manages), [manages, me]);
  const [removing, setRemoving] = useState<ContextEntry | null>(null);
  async function remove(entry: ContextEntry) {
    // The hub deletes only what is put away, so a live page goes to the archive first.
    if (entry.status === "active") await hub().changeContext(entry.id, { status: "archived" });
    await hub().deleteContext(entry.id);
    if (openId !== null && trail([...(pages ?? []), ...(away ?? []), ...(waiting ?? [])], openId).some((above) => above.id === entry.id)) setOpen(null);
    refresh();
  }
  const shelfName = (value: Shelf) => (value === "pages" ? t("Pages") : value === "proposed" ? t("Proposed") : t("Archived"));

  return (
    <DialogSheet
      onClose={onClose}
      onEscape={escape}
      label={t("Pages")}
      layout="overlay fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-8 phone:p-0"
      scrim="fixed inset-0 z-[120] bg-black/55 backdrop-blur-sm"
      className="relative flex h-full max-h-[56rem] w-full max-w-6xl overflow-hidden rounded-2xl border bg-background shadow-2xl phone:max-h-none phone:rounded-none phone:border-0"
    >
        <aside className={cn("flex w-[17.5rem] shrink-0 flex-col border-e bg-muted/30 phone:w-full phone:border-e-0", open !== null && "phone:hidden")}>
          <div className="flex flex-col gap-2.5 px-3 pt-4 pb-2">
            <div className="flex items-center gap-2 px-1.5">
              <BookOpenIcon className="size-4.5 text-primary" />
              <h2 className="text-sm font-semibold">{t("Pages")}</h2>
              <button type="button" onClick={onClose} aria-label={t("Close")} className="ms-auto hidden size-10 items-center justify-center rounded-md text-muted-foreground phone:flex">
                <XIcon className="size-5" />
              </button>
            </div>
            {channel ? (
              <div role="tablist" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5">
                {[false, true].map((value) => (
                  <button key={String(value)} type="button" role="tab" aria-selected={onChannel === value} onClick={() => setOnChannel(value)} className={cn("flex min-w-0 items-center justify-center gap-1 truncate rounded-md px-2 py-1 text-xs font-medium transition-colors", onChannel === value ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                    {value ? (
                      <>
                        <HashIcon className="size-3.5 shrink-0" />
                        <span className="truncate">{channel.name}</span>
                      </>
                    ) : (
                      <span className="truncate">{organization.name}</span>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-1.5 text-xs text-muted-foreground">{organization.name}</p>
            )}
            <label className="relative">
              <SearchIcon className="pointer-events-none absolute start-2 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search the pages")} aria-label={t("Search the pages")} className="h-8 w-full rounded-md border bg-background ps-7 pe-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40" />
            </label>
          </div>

          <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-label={t("Pages")}>
            {query.trim() ? (
              <Hits hits={found.hits} error={found.error} openId={openId} onOpen={(id) => setOpen({ kind: "page", id })} />
            ) : shelf === "pages" ? (
              <>
                <div className="flex items-center justify-between px-1.5 pt-2 pb-1">
                  <span className="text-2xs font-medium text-muted-foreground">{onChannel ? t("Channel pages") : t("Organization pages")}</span>
                  <button type="button" onClick={() => void create(null)} title={writes ? t("New page") : t("Suggest a page")} aria-label={writes ? t("New page") : t("Suggest a page")} className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
                    <PlusIcon className="size-3.5" />
                  </button>
                </div>
                {pages === null ? (
                  <ListSkeleton rows={4} lines={1} className="mt-1" />
                ) : pages.length === 0 ? (
                  <button type="button" onClick={() => void create(null)} className="mx-1 mt-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent">
                    <PlusIcon className="size-4" />
                    {writes ? t("New page") : t("Suggest a page")}
                  </button>
                ) : (
                  <Tree items={pages} writes={writes} openId={openId} may={may} onOpen={(id) => setOpen({ kind: "page", id })} onAdd={(parent) => void create(parent)} onMove={(entry, update) => void change(entry, update)} onArchive={(entry) => void change(entry, { status: "archived" })} onRemove={setRemoving} />
                )}
              </>
            ) : (
              <>
                <p className="px-1.5 pt-2 pb-1 text-2xs font-medium text-muted-foreground">{shelfName(shelf)}</p>
                <Shelved items={shelf === "proposed" ? waiting : away} empty={shelf === "proposed" ? t("Nothing waits to be taken in.") : t("Nothing is archived.")} openId={openId} nameOf={nameOf} may={may} onOpen={(id) => setOpen({ kind: "page", id })} onRemove={setRemoving} />
              </>
            )}
          </nav>

          <div className="flex flex-col gap-0.5 border-t px-2 py-2">
            {(["pages", "proposed", "archived"] as const).map((value) => {
              const Icon = value === "pages" ? FileTextIcon : value === "proposed" ? InboxIcon : ArchiveIcon;
              const count = value === "proposed" ? (waiting?.length ?? 0) : 0;
              const on = shelf === value && !query.trim();
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setShelf(value);
                    setQuery("");
                  }}
                  className={cn("flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors", on ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}
                >
                  <Icon className="size-4" />
                  <span className="flex-1 text-start">{shelfName(value)}</span>
                  {count > 0 ? <span className="rounded-full bg-primary px-1.5 text-2xs text-primary-foreground tabular-nums">{count}</span> : null}
                </button>
              );
            })}
            <div className="mt-1.5 flex flex-col gap-1 px-2" title={t("Pinned pages go to every session in whole; the rest is found by search.")}>
              <div className="flex justify-between text-2xs text-muted-foreground">
                <span>{t("Pinned")}</span>
                <span className="tabular-nums">{t("{used} of {max} characters", { used: pinned.toLocaleString(lang()), max: PINNED_MAX.toLocaleString(lang()) })}</span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full", pinned > PINNED_MAX * 0.9 ? "bg-warning" : "bg-primary")} style={{ width: `${Math.max(1, Math.min(100, (pinned / PINNED_MAX) * 100))}%` }} />
              </div>
            </div>
          </div>
        </aside>

        <section className={cn("relative flex min-w-0 flex-1 flex-col", open === null && "phone:hidden")}>
          <button type="button" onClick={onClose} aria-label={t("Close")} className="absolute end-3 top-2.5 z-10 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground phone:hidden">
            <XIcon className="size-4" />
          </button>
          <button type="button" onClick={() => setOpen(null)} aria-label={t("Back")} className="absolute start-1 top-0.5 z-10 hidden size-10 items-center justify-center rounded-md text-muted-foreground phone:flex">
            <ChevronLeftIcon className="size-6" />
          </button>
          {problem ? (
            <p role="alert" className="mx-6 me-12 mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {problem}
            </p>
          ) : null}
          {open?.kind === "draft" ? (
            <Draft
              key="draft"
              channel={onChannel && channel ? channel.id : null}
              onCancel={() => setOpen(null)}
              onSend={async (title, body, icon) => {
                try {
                  const made = await hub().addContext(scope, { title, body, icon, proposed: true }, idempotency());
                  saved(made);
                  setShelf("proposed");
                  setOpen({ kind: "page", id: made.id });
                  refresh();
                } catch (error) {
                  setProblem(reason(error));
                }
              }}
              onError={setProblem}
            />
          ) : current ? (
            <Page
              key={current.id}
              kept={pageKey(organization.id, current.id)}
              entry={current}
              path={trail(pages ?? [], current.id)}
              fresh={open?.kind === "page" && open.fresh === true}
              channel={onChannel && channel ? channel.id : null}
              version={seen}
              writes={writes}
              archives={current.channel_id === null ? manages : current.created_by === me || manages}
              room={PINNED_MAX - pinnedSize(pages ?? [], current.id)}
              onDeleted={() => {
                setOpen(null);
                refresh();
              }}
              nameOf={nameOf}
              onOpen={(id) => setOpen({ kind: "page", id })}
              onSaved={saved}
              onChange={(update) => change(current, update)}
              onError={setProblem}
            />
          ) : (
            <Empty writes={writes} scope={onChannel && channel ? `#${channel.name}` : organization.name} onCreate={() => void create(null)} />
          )}
        </section>
      <ConfirmDelete
        open={removing !== null}
        layer="z-[130]"
        title={t("Delete this page for good?")}
        description={t("“{page}” and the pages under it are deleted with all their versions. This cannot be undone.", { page: removing ? titled(removing) : "" })}
        action={t("Delete forever")}
        onConfirm={async () => {
          if (removing) await remove(removing);
        }}
        onClose={() => setRemoving(null)}
      />
    </DialogSheet>
  );
}

function Empty({ writes, scope, onCreate }: { writes: boolean; scope: string; onCreate: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-10 text-center">
      <BookOpenIcon className="size-9 text-muted-foreground/60" strokeWidth={1.5} />
      <p className="max-w-sm text-sm text-muted-foreground">{t("Pages of {scope}: what every agent here should know. Open one on the left, or start a new one.", { scope })}</p>
      <Button size="sm" onClick={onCreate}>
        <PlusIcon />
        {writes ? t("New page") : t("Suggest a page")}
      </Button>
    </div>
  );
}

// -- The tree -------------------------------------------------------------------------------------

type Drop = { id: string; where: "before" | "inside" | "after" } | null;

function Tree({ items, writes, openId, may, onOpen, onAdd, onMove, onArchive, onRemove }: { items: ContextEntry[]; writes: boolean; openId: string | null; may: (entry: ContextEntry) => boolean; onOpen: (id: string) => void; onAdd: (parent: string) => void; onMove: (entry: ContextEntry, update: ContextChange) => void; onArchive: (entry: ContextEntry) => void; onRemove: (entry: ContextEntry) => void }) {
  const tree = useMemo(() => pageTree(items), [items]);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  // Opening a page unfolds the pages above it once; after that the arrows fold them again.
  useEffect(() => {
    if (!openId) return;
    const above = trail(items, openId).map((entry) => entry.id);
    setShut((was) => (above.some((id) => was.has(id)) ? new Set([...was].filter((id) => !above.includes(id))) : was));
    // Only when another page opens, not each time the list is asked again.
  }, [openId]);

  /** Whether `under` sits somewhere inside `id`. */
  const inside = (id: string, under: string): boolean => trail(items, under).some((entry) => entry.id === id);

  function land(target: ContextEntry, where: "before" | "inside" | "after") {
    const moving = items.find((entry) => entry.id === dragged);
    setDragged(null);
    setDrop(null);
    if (!moving || moving.id === target.id || inside(moving.id, target.id)) return;
    if (where === "inside") {
      if (moving.parent_id !== target.id) onMove(moving, { parent_id: target.id });
      setShut((was) => {
        const next = new Set(was);
        next.delete(target.id);
        return next;
      });
      return;
    }
    const parent = target.parent_id ?? null;
    const siblings = items.filter((entry) => (entry.parent_id ?? null) === parent && entry.id !== moving.id).sort((a, b) => a.position - b.position);
    const at = siblings.findIndex((entry) => entry.id === target.id);
    const position = where === "before" ? between(siblings[at - 1]?.position ?? null, target.position) : between(target.position, siblings[at + 1]?.position ?? null);
    onMove(moving, { ...((moving.parent_id ?? null) !== parent ? { parent_id: parent } : {}), position });
  }

  const toggle = (id: string) =>
    setShut((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const row = (node: PageNode, depth: number) => {
    const { entry } = node;
    const closed = shut.has(entry.id);
    const zone = drop?.id === entry.id ? drop.where : null;
    const over = (event: DragEvent<HTMLDivElement>) => {
      if (!dragged || dragged === entry.id) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      const y = (event.clientY - box.top) / box.height;
      setDrop({ id: entry.id, where: y < 0.28 ? "before" : y > 0.72 ? "after" : "inside" });
    };
    return (
      <li key={entry.id}>
        <div
          draggable={writes}
          onDragStart={(event) => {
            setDragged(entry.id);
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => {
            setDragged(null);
            setDrop(null);
          }}
          onDragOver={over}
          onDragLeave={() => setDrop((was) => (was?.id === entry.id ? null : was))}
          onDrop={(event) => {
            event.preventDefault();
            if (zone) land(entry, zone);
          }}
          className={cn(
            "phone:min-h-11 phone:text-base group/row relative flex h-7 items-center gap-1 rounded-md pe-1 text-sm transition-colors",
            openId === entry.id ? "bg-accent font-medium text-foreground" : "text-foreground/85 hover:bg-accent/60",
            zone === "inside" && "bg-primary/15 ring-1 ring-primary/40",
            dragged === entry.id && "opacity-50",
          )}
          style={{ paddingInlineStart: `${depth * 14 + 2}px` }}
        >
          {zone === "before" ? <span className="absolute inset-x-1 -top-px h-0.5 rounded bg-primary" /> : null}
          {zone === "after" ? <span className="absolute inset-x-1 -bottom-px h-0.5 rounded bg-primary" /> : null}
          <button type="button" aria-label={closed ? t("Expand") : t("Collapse")} onClick={() => toggle(entry.id)} className={cn("flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent", node.children.length === 0 && "invisible")}>
            <ChevronRightIcon className={cn("size-3.5 transition-transform", !closed && "rotate-90")} />
          </button>
          <button type="button" onClick={() => onOpen(entry.id)} className="flex min-w-0 flex-1 items-center gap-1.5 text-start">
            <span className="flex size-4.5 shrink-0 items-center justify-center text-[0.9rem] leading-none">{entry.icon ?? <FileTextIcon className="size-4 text-muted-foreground" />}</span>
            <span className={cn("truncate", !entry.title.trim() && "text-muted-foreground")}>{titled(entry)}</span>
          </button>
          {entry.pinned ? <PinIcon className="size-3 shrink-0 text-primary" aria-label={t("Pinned")} /> : null}
          {writes ? (
            <button type="button" onClick={() => onAdd(entry.id)} title={t("Add a page inside")} aria-label={t("Add a page inside")} className="flex size-5 shrink-0 items-center justify-center phone:size-9 rounded text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100">
              <PlusIcon className="size-3.5" />
            </button>
          ) : null}
          {may(entry) ? (
            <>
              <button type="button" onClick={() => onArchive(entry)} title={t("Archive")} aria-label={t("Archive")} className="flex size-5 shrink-0 items-center justify-center phone:size-9 rounded text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100">
                <ArchiveIcon className="size-3.5" />
              </button>
              <button type="button" onClick={() => onRemove(entry)} title={t("Delete forever")} aria-label={t("Delete forever")} className="flex size-5 shrink-0 items-center justify-center phone:size-9 rounded text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover/row:opacity-100 hover:bg-accent hover:text-destructive-foreground focus-visible:opacity-100">
                <Trash2Icon className="size-3.5" />
              </button>
            </>
          ) : null}
        </div>
        {node.children.length > 0 && !closed ? <ul>{node.children.map((child) => row(child, depth + 1))}</ul> : null}
      </li>
    );
  };

  return <ul className="flex flex-col gap-px">{tree.map((node) => row(node, 0))}</ul>;
}

function Hits({ hits, error, openId, onOpen }: { hits: { entry: ContextEntry; snippet: string }[] | null; error: Error | null; openId: string | null; onOpen: (id: string) => void }) {
  if (error) return <p className="px-2 pt-3 text-xs text-destructive">{reason(error)}</p>;
  if (hits === null) return <Spinner className="mx-auto mt-6" />;
  if (hits.length === 0) return <p className="px-2 pt-3 text-xs text-muted-foreground">{t("Nothing found.")}</p>;
  return (
    <ul className="flex flex-col gap-0.5 pt-1">
      {hits.map(({ entry, snippet }) => (
        <li key={entry.id}>
          <button type="button" onClick={() => onOpen(entry.id)} className={cn("flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-start", openId === entry.id ? "bg-accent" : "hover:bg-accent/60")}>
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <span className="text-[0.9rem] leading-none">{entry.icon ?? "📄"}</span>
              <span className="truncate">{titled(entry)}</span>
            </span>
            <span className="line-clamp-2 text-2xs text-muted-foreground">{snippet}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Shelved({ items, empty, openId, nameOf, may, onOpen, onRemove }: { items: ContextEntry[] | null; empty: string; openId: string | null; nameOf: (account: string) => string; may: (entry: ContextEntry) => boolean; onOpen: (id: string) => void; onRemove: (entry: ContextEntry) => void }) {
  if (items === null) return <Spinner className="mx-auto mt-6" />;
  if (items.length === 0) return <p className="px-2 pt-1 text-xs text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((entry) => (
        <li key={entry.id} className="group/row relative">
          {may(entry) ? (
            <button type="button" onClick={() => onRemove(entry)} title={t("Delete forever")} aria-label={t("Delete forever")} className="absolute end-1.5 top-1.5 z-10 flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover/row:opacity-100 hover:bg-accent hover:text-destructive-foreground focus-visible:opacity-100">
              <Trash2Icon className="size-3.5" />
            </button>
          ) : null}
          <button type="button" onClick={() => onOpen(entry.id)} className={cn("flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 pe-8 text-start", openId === entry.id ? "bg-accent" : "hover:bg-accent/60")}>
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <span className="text-[0.9rem] leading-none">{entry.icon ?? "📄"}</span>
              <span className="truncate">{titled(entry)}</span>
            </span>
            <span className="text-2xs text-muted-foreground">
              {entry.source?.by === "agent" ? t("suggested by an agent") : nameOf(entry.created_by)} · {when(entry.updated_at)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// -- A page ---------------------------------------------------------------------------------------

function IconPicker({ icon, onPick, onClose }: { icon: string | null; onPick: (icon: string | null) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [onClose]);
  return (
    <div ref={box} className="absolute top-full z-30 mt-1 w-[17rem] rounded-xl border bg-popover p-2 shadow-lg">
      <div className="grid grid-cols-8 gap-0.5">
        {ICONS.map((item) => (
          <button key={item} type="button" onClick={() => onPick(item)} className={cn("flex size-8 items-center justify-center rounded-md text-lg hover:bg-accent", item === icon && "bg-accent")}>
            {item}
          </button>
        ))}
      </div>
      {icon ? (
        <button type="button" onClick={() => onPick(null)} className="mt-1.5 w-full rounded-md px-2 py-1 text-start text-xs text-muted-foreground hover:bg-accent">
          {t("Remove the icon")}
        </button>
      ) : null}
    </div>
  );
}

function Title({ value, editable, autoFocus, onChange, onDown }: { value: string; editable: boolean; autoFocus: boolean; onChange: (value: string) => void; onDown: () => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  useEffect(() => {
    if (autoFocus) area.current?.focus();
  }, [autoFocus]);
  return (
    <textarea
      ref={area}
      data-page-title=""
      value={value}
      readOnly={!editable}
      rows={1}
      maxLength={120}
      placeholder={t("Untitled")}
      aria-label={t("Page title")}
      onChange={(event) => onChange(event.target.value.replace(/\n/g, ""))}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || (event.key === "ArrowDown" && event.currentTarget.selectionStart === event.currentTarget.value.length)) {
          event.preventDefault();
          onDown();
        }
      }}
      className="w-full resize-none overflow-hidden bg-transparent text-[2rem] phone:text-[1.75rem]! leading-tight font-bold tracking-tight outline-none placeholder:text-muted-foreground/45"
    />
  );
}

function Cover({ icon, editable, onPick }: { icon: string | null; editable: boolean; onPick: (icon: string | null) => void }) {
  const [picking, setPicking] = useState(false);
  const close = useCallback(() => setPicking(false), []);
  return (
    <div className="group/cover relative mb-1 flex min-h-8 items-end">
      {icon ? (
        <button type="button" disabled={!editable} onClick={() => setPicking(true)} className="rounded-lg p-1 text-5xl leading-none enabled:hover:bg-accent" aria-label={t("Change the icon")}>
          {icon}
        </button>
      ) : editable ? (
        <button type="button" onClick={() => setPicking(true)} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/cover:opacity-100 pointer-coarse:opacity-100 hover:bg-accent focus-visible:opacity-100">
          <SmileIcon className="size-3.5" />
          {t("Add an icon")}
        </button>
      ) : null}
      {picking ? (
        <IconPicker
          icon={icon}
          onClose={close}
          onPick={(picked) => {
            setPicking(false);
            onPick(picked);
          }}
        />
      ) : null}
    </div>
  );
}

interface PageProps {
  entry: ContextEntry;
  /** Where its unsent text is kept (state/pageDrafts). */
  kept: string;
  path: ContextEntry[];
  fresh: boolean;
  /** The page is gone for good: the panel closes it. */
  onDeleted: () => void;
  channel: string | null;
  version: number;
  writes: boolean;
  archives: boolean;
  /** Characters left for pinned pages besides this one. */
  room: number;
  nameOf: (account: string) => string;
  onOpen: (id: string) => void;
  onSaved: (entry: ContextEntry) => void;
  onChange: (update: ContextChange) => Promise<void>;
  onError: (message: string | null) => void;
}

function Page({ entry, kept, path, fresh, channel, version, writes, archives, room, nameOf, onOpen, onSaved, onChange, onDeleted, onError }: PageProps) {
  const editable = writes && entry.status !== "archived";
  const stored = usePageDraft(kept);
  // Text for a page that may no longer be changed waits until it may.
  const draft = editable ? stored : null;
  const conflict = draft !== null && changedMeanwhile(draft, entry);
  const { title, body, icon = null } = { ...entry, ...draft?.mine };
  const [versions, setVersions] = useState(false);
  const [looking, setLooking] = useState<ContextRevision | null>(null);
  const [removing, setRemoving] = useState(false);
  const editor = useRef<Editor | null>(null);
  const latest = useRef(entry);
  latest.current = entry;
  const going = useRef(Promise.resolve());

  const save = useCallback(
    (over = false): Promise<void> =>
      (going.current = going.current.then(() =>
        savePage(
          kept,
          latest.current,
          hub().changeContext,
          (saved) => {
            latest.current = saved;
            // Drawn before the draft goes: the page would otherwise show the text from before for a moment.
            flushSync(() => onSaved(saved));
          },
          over,
        ),
      )),
    [kept, onSaved],
  );
  const typed = (text: PageText) => writePage(kept, latest.current, text);

  const problem = draft?.problem ?? null;
  useEffect(() => {
    if (draft === null || draft.saving || conflict) return;
    const status = (problem as { status?: number } | null)?.status ?? 0;
    // What the hub refused it refuses again, until the text is another one.
    if (problem !== null && status > 0 && status < 500) return;
    const timer = setTimeout(() => void save(), problem === null ? QUIET_MS : RETRY_MS);
    return () => clearTimeout(timer);
  }, [draft, conflict, problem, save]);
  useEffect(() => {
    if (problem === null) return;
    onError(reason(problem));
    return () => {
      if (pageDraft(kept)?.problem == null) onError(null);
    };
  }, [problem, kept, onError]);
  // What is still waiting goes out when the page closes.
  const mayWrite = useRef(editable);
  mayWrite.current = editable;
  useEffect(() => () => void (mayWrite.current && save()), [save]);

  const history = useContextHistory(versions ? entry.id : null, version + entry.version);
  const pinTooBig = !entry.pinned && entry.title.length + entry.body.length > room;
  const focusBody = useCallback(() => editor.current?.chain().focus("start").run(), []);
  const ready = useCallback((made: Editor) => {
    editor.current = made;
  }, []);
  const settle = (then: ContextChange) => void save().then(() => onChange(then));

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-11 shrink-0 items-center gap-1.5 ps-5 pe-12 text-sm phone:ps-12 phone:pe-2">
          <ol className="flex min-w-0 flex-1 items-center gap-0.5 text-muted-foreground">
            {path.map((above) => (
              <li key={above.id} className="flex min-w-0 items-center gap-0.5">
                <button type="button" onClick={() => onOpen(above.id)} className="max-w-40 truncate rounded px-1 py-0.5 hover:bg-accent hover:text-foreground">
                  {above.icon ? `${above.icon} ` : ""}
                  {titled(above)}
                </button>
                <span className="text-muted-foreground/50">/</span>
              </li>
            ))}
            <li className="truncate px-1 text-foreground">
              {icon ? `${icon} ` : ""}
              {title.trim() || t("Untitled")}
            </li>
          </ol>
          <span className="me-1 shrink-0 text-2xs text-muted-foreground" aria-live="polite">
            {draft === null ? "" : conflict || problem !== null ? t("Not saved") : t("Saving…")}
          </span>
          {entry.status === "active" && writes ? (
            <Button size="icon-sm" variant="ghost" disabled={pinTooBig} title={entry.pinned ? t("Unpin: agents find it by search") : pinTooBig ? t("Not enough room among pinned pages") : t("Pin: every agent reads it in whole")} aria-pressed={entry.pinned} onClick={() => settle({ pinned: !entry.pinned })}>
              {entry.pinned ? <PinOffIcon /> : <PinIcon />}
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant={versions ? "secondary" : "ghost"}
            title={t("Versions")}
            aria-pressed={versions}
            onClick={() => {
              setVersions((was) => !was);
              setLooking(null);
            }}
          >
            <HistoryIcon />
          </Button>
          {entry.status === "active" && archives ? (
            <Button size="icon-sm" variant="ghost" title={t("Archive with the pages inside")} onClick={() => settle({ status: "archived" })}>
              <ArchiveIcon />
            </Button>
          ) : null}
        </header>

        {conflict ? (
          <div role="alert" className="mx-auto mt-1 flex w-[calc(100%-3rem)] max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2 text-sm">
            <span className="min-w-0 grow basis-48">{t("{name} changed this page while your text was not saved yet.", { name: nameOf(entry.updated_by) })}</span>
            <Button size="sm" variant="ghost" aria-pressed={looking !== null} onClick={() => setLooking(looking === null ? { ...entry, edited_by: entry.updated_by, edited_at: entry.updated_at } : null)}>
              {looking === null ? t("Show the new one") : t("Back to mine")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setLooking(null);
                dropPage(kept);
              }}
            >
              {t("Drop mine, show the new one")}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setLooking(null);
                void save(true);
              }}
            >
              {t("Replace it with mine")}
            </Button>
          </div>
        ) : null}

        {entry.status === "proposed" ? (
          <div className="mx-auto mt-1 flex w-[calc(100%-3rem)] max-w-3xl items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2 text-sm">
            <InboxIcon className="size-4 shrink-0" />
            <span className="flex-1">{entry.source?.by === "agent" ? t("An agent suggested this page. Agents use it once somebody takes it in.") : t("{name} suggested this page. Agents use it once somebody takes it in.", { name: nameOf(entry.created_by) })}</span>
            {archives && !writes ? (
              <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
                <Trash2Icon />
                {t("Delete forever")}
              </Button>
            ) : null}
            {writes ? (
              <>
                {archives ? (
                  <Button size="icon-sm" variant="ghost" title={t("Delete forever")} aria-label={t("Delete forever")} onClick={() => setRemoving(true)}>
                    <Trash2Icon />
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => settle({ status: "archived" })}>
                  <XIcon />
                  {t("Decline")}
                </Button>
                <Button size="sm" onClick={() => settle({ status: "active" })}>
                  <CheckIcon />
                  {t("Take it in")}
                </Button>
              </>
            ) : null}
          </div>
        ) : entry.status === "archived" ? (
          <div className="mx-auto mt-1 flex w-[calc(100%-3rem)] max-w-3xl items-center gap-3 rounded-lg border bg-muted/60 px-4 py-2 text-sm">
            <ArchiveIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1 text-muted-foreground">{t("This page is archived. Agents do not see it.")}</span>
            {archives ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
                  <Trash2Icon />
                  {t("Delete forever")}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => void onChange({ status: "active" })}>
                  <ArchiveRestoreIcon />
                  {t("Bring back")}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}

        <div data-page-scroll="" className="relative min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-14 pt-10 phone:px-5 phone:pt-12">
            {looking ? (
              <>
                <div className="mb-6 flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2 text-sm">
                  <HistoryIcon className="size-4 shrink-0 text-primary" />
                  <span className="flex-1">{t("Version {n} by {name}, {when}", { n: looking.version, name: nameOf(looking.edited_by), when: when(looking.edited_at) })}</span>
                  <Button size="sm" variant="ghost" onClick={() => setLooking(null)}>
                    {t("Back to the page")}
                  </Button>
                  {editable && looking.version !== entry.version ? (
                    <Button
                      size="sm"
                      onClick={() => {
                        const back = looking;
                        setLooking(null);
                        settle({ title: back.title, body: back.body, icon: back.icon ?? null });
                      }}
                    >
                      {t("Restore this version")}
                    </Button>
                  ) : null}
                </div>
                {looking.icon ? <p className="mb-1 p-1 text-5xl leading-none">{looking.icon}</p> : null}
                <h1 className="text-[2rem] leading-tight font-bold tracking-tight">{titled(looking)}</h1>
                <div className="mt-5">
                  <PageEditor key={`v${looking.version}`} body={looking.body} editable={false} channel={channel} onChange={() => {}} onError={onError} />
                </div>
              </>
            ) : (
              <>
                <Cover
                  icon={icon}
                  editable={editable}
                  onPick={(picked) => typed({ icon: picked })}
                />
                <Title
                  value={title}
                  editable={editable}
                  autoFocus={fresh}
                  onDown={focusBody}
                  onChange={(value) => typed({ title: value })}
                />
                <p className="mt-1 mb-5 text-xs text-muted-foreground">
                  {t("Added by {name}", { name: nameOf(entry.created_by) })} · {when(entry.created_at)}
                  {entry.source ? ` · ${entry.source.room_id ? t("from a session") : t("from the chat")}${entry.source.by === "agent" ? `, ${t("suggested by an agent")}` : ""}` : ""}
                  {entry.version > 1 ? ` · ${t("changed by {name}", { name: nameOf(entry.updated_by) })} · ${when(entry.updated_at)}` : ""}
                </p>
                <PageEditor
                  body={body}
                  editable={editable}
                  channel={channel}
                  onReady={ready}
                  onLeaveTop={() => document.querySelector<HTMLTextAreaElement>("textarea[data-page-title]")?.focus()}
                  onChange={(markdown) => {
                    if (markdown !== (pageDraft(kept)?.mine.body ?? latest.current.body)) typed({ body: markdown });
                  }}
                  onError={onError}
                />
              </>
            )}
          </div>
        </div>
      </div>

      {versions ? (
        <aside className="flex w-60 shrink-0 flex-col border-s bg-muted/20" aria-label={t("Versions")}>
          <h3 className="px-4 pt-12 pb-2 text-xs font-semibold text-muted-foreground">{t("Versions")}</h3>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {history === null ? (
              <Spinner className="mx-auto mt-4" />
            ) : (
              <ul className="flex flex-col gap-0.5">
                {history.map((revision) => (
                  <li key={revision.version}>
                    <button type="button" onClick={() => setLooking(revision.version === entry.version && !conflict ? null : revision)} className={cn("flex w-full flex-col rounded-md px-2.5 py-1.5 text-start", (looking?.version ?? entry.version) === revision.version ? "bg-accent" : "hover:bg-accent/60")}>
                      <span className="flex items-center justify-between text-sm font-medium">
                        {t("Version {n}", { n: revision.version })}
                        {revision.version === entry.version ? <span className="text-2xs font-normal text-muted-foreground">{t("Current")}</span> : null}
                      </span>
                      <span className="text-2xs text-muted-foreground">
                        {nameOf(revision.edited_by)} · {when(revision.edited_at)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      ) : null}
      <ConfirmDelete
        open={removing}
        layer="z-[130]"
        title={t("Delete this page for good?")}
        description={t("“{page}” and the pages under it are deleted with all their versions. This cannot be undone.", { page: titled(entry) })}
        action={t("Delete forever")}
        onConfirm={async () => {
          await hub().deleteContext(entry.id);
          onDeleted();
        }}
        onClose={() => setRemoving(false)}
      />
    </div>
  );
}

/** A page suggested by somebody who cannot write this context: nothing is kept until it is sent. */
function Draft({ channel, onCancel, onSend, onError }: { channel: string | null; onCancel: () => void; onSend: (title: string, body: string, icon: string | null) => Promise<void>; onError: (message: string | null) => void }) {
  const [title, setTitle] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [written, setWritten] = useState(false);
  const [sending, setSending] = useState(false);
  const body = useRef("");
  const editor = useRef<Editor | null>(null);
  const ready = useCallback((made: Editor) => {
    editor.current = made;
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 ps-5 pe-12 text-sm">
        <span className="flex-1 text-muted-foreground">{t("Suggest a page")}</span>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("Cancel")}
        </Button>
        <Button
          size="sm"
          disabled={sending || (!title.trim() && !written)}
          onClick={() => {
            setSending(true);
            void onSend(title.trim(), body.current, icon).finally(() => setSending(false));
          }}
        >
          {sending ? <Spinner size="sm" /> : <SendIcon />}
          {t("Send the suggestion")}
        </Button>
      </header>
      <div data-page-scroll="" className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-14 pt-8 phone:px-5">
          <p className="mb-5 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">{t("Owners and admins write the organization's pages. Your page waits for one of them to take it in.")}</p>
          <Cover icon={icon} editable onPick={setIcon} />
          <Title value={title} editable autoFocus onChange={setTitle} onDown={() => editor.current?.chain().focus("start").run()} />
          <div className="mt-5">
            <PageEditor
              body=""
              editable
              channel={channel}
              onReady={ready}
              onChange={(markdown) => {
                body.current = markdown;
                setWritten(markdown.trim() !== "");
              }}
              onError={onError}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
