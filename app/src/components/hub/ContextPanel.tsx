// What an organization and a channel know (ADR 0027), full screen: the entries down the left, with
// search and what waits to be taken in; the one picked on the right, as it reads, as it is edited and
// as it was. Every entry says who wrote it and where it came from, so nothing in it is a mystery.
import { ArchiveIcon, ArchiveRestoreIcon, BookOpenIcon, CheckIcon, FileTextIcon, HashIcon, HistoryIcon, LightbulbIcon, PencilIcon, PinIcon, PinOffIcon, PlusIcon, ScaleIcon, SearchIcon, StickyNoteIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ContextEntry, ContextKind, ContextStatus, HubChannel } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { idempotency, PINNED_MAX, pinnedSize, useContextEntries, useContextHistory, useContextSearch, type ContextScope } from "~/state/knowledge";
import { Markdown } from "../chat/Markdown";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Attachments } from "./Attachments";

const KINDS: { kind: Exclude<ContextKind, "file">; label: () => string; Icon: typeof StickyNoteIcon }[] = [
  { kind: "note", label: () => t("Note"), Icon: StickyNoteIcon },
  { kind: "decision", label: () => t("Decision"), Icon: ScaleIcon },
  { kind: "fact", label: () => t("Fact"), Icon: LightbulbIcon },
];
const KIND_ICON: Record<ContextKind, typeof StickyNoteIcon> = { note: StickyNoteIcon, decision: ScaleIcon, fact: LightbulbIcon, file: FileTextIcon };
const kindLabel = (kind: ContextKind): string => (kind === "file" ? t("File") : KINDS.find((item) => item.kind === kind)!.label());

/** An entry's text without its markdown marks, for a line in the list. */
const plain = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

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
  onClose: () => void;
}

type Picked = { kind: "entry"; id: string } | { kind: "new" } | null;

export function ContextPanel({ organization, channel, version, me, manages, nameOf, onClose }: ContextPanelProps) {
  const [onChannel, setOnChannel] = useState(channel !== null);
  const scope: ContextScope = onChannel && channel ? { channel: channel.id } : { organization: organization.id };
  const [status, setStatus] = useState<ContextStatus>("active");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Picked>(null);
  const [asked, setAsked] = useState(0);
  const seen = version + asked;
  const entries = useContextEntries(scope, status, seen);
  const proposed = useContextEntries(scope, "proposed", seen);
  const active = useContextEntries(scope, "active", seen);
  const found = useContextSearch(organization.id, onChannel && channel ? channel.id : null, status === "active" ? query : "", seen);
  // The organization's context is written by owners and admins; a channel's by anyone in it.
  const writes = onChannel || manages;

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  useEffect(() => setPicked(null), [onChannel, status]);

  const shown = useMemo(() => {
    if (status === "active" && query.trim()) {
      // Search keeps only this scope's entries; the organization's show up in a channel's search too.
      return found.hits?.map((hit) => ({ entry: hit.entry, snippet: hit.snippet })) ?? null;
    }
    const words = query.trim().toLowerCase();
    const items = entries.items?.filter((entry) => !words || `${entry.title} ${entry.body}`.toLowerCase().includes(words));
    return items?.map((entry) => ({ entry, snippet: null as string | null })) ?? null;
  }, [status, query, found.hits, entries.items]);

  const all = [...(entries.items ?? []), ...(found.hits?.map((hit) => hit.entry) ?? []), ...(proposed.items ?? []), ...(active.items ?? [])];
  const current = picked?.kind === "entry" ? all.find((entry) => entry.id === picked.id) ?? null : null;
  const pinned = pinnedSize(active.items ?? []);
  const changed = () => setAsked((count) => count + 1);

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm sm:p-8" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t("Context")} className="relative flex h-full max-h-[54rem] w-full max-w-6xl overflow-hidden rounded-2xl border bg-background shadow-2xl">
        <aside className="flex w-[24rem] shrink-0 flex-col border-e">
          <div className="flex flex-col gap-3 border-b px-5 pt-5 pb-4">
            <div className="flex items-center gap-2">
              <BookOpenIcon className="size-5 text-primary" />
              <h2 className="text-lg font-semibold">{t("Context")}</h2>
            </div>
            {channel ? (
              <div role="tablist" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                {[false, true].map((value) => (
                  <button key={String(value)} type="button" role="tab" aria-selected={onChannel === value} onClick={() => setOnChannel(value)} className={cn("flex min-w-0 items-center justify-center gap-1 truncate rounded-md px-2 py-1.5 text-xs font-medium transition-colors", onChannel === value ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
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
              <p className="text-sm text-muted-foreground">{organization.name}</p>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">
              {onChannel ? t("What agents in this channel know. Pinned entries go to every room in whole; the rest is found by search.") : t("What every agent in the organization knows. Pinned entries go to every room in whole; the rest is found by search.")}
            </p>
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-2xs text-muted-foreground">
                <span>{t("Pinned")}</span>
                <span className="tabular-nums">{t("{used} of {max} characters", { used: pinned.toLocaleString(), max: PINNED_MAX.toLocaleString() })}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full", pinned > PINNED_MAX * 0.9 ? "bg-warning" : "bg-primary")} style={{ width: `${Math.min(100, (pinned / PINNED_MAX) * 100)}%` }} />
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-2 border-b px-3 py-3">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
              {(["active", "proposed", "archived"] as const).map((value) => (
                <button key={value} type="button" aria-pressed={status === value} onClick={() => setStatus(value)} className={cn("flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors", status === value ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                  {value === "active" ? t("In use") : value === "proposed" ? t("Proposed") : t("Archived")}
                  {value === "proposed" && (proposed.items?.length ?? 0) > 0 ? <span className="rounded-full bg-primary px-1.5 text-2xs text-primary-foreground tabular-nums">{proposed.items!.length}</span> : null}
                </button>
              ))}
            </div>
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search the context")} aria-label={t("Search the context")} className="ps-8" />
            </div>
            <Button size="sm" variant={picked?.kind === "new" ? "secondary" : "default"} onClick={() => setPicked({ kind: "new" })}>
              <PlusIcon /> {writes ? t("Add to context") : t("Suggest an entry")}
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {shown === null ? (
              entries.error ?? found.error ? (
                <p className="p-3 text-xs text-destructive-foreground">{reason((entries.error ?? found.error)!)}</p>
              ) : (
                <div className="flex justify-center p-6">
                  <Spinner />
                </div>
              )
            ) : shown.length === 0 ? (
              <p className="p-4 text-center text-xs leading-relaxed text-muted-foreground">
                {query.trim() ? t("Nothing found.") : status === "proposed" ? t("Nothing waits to be taken in.") : status === "archived" ? t("Nothing is archived.") : t("Nothing here yet. Add what an agent should know: what the team builds, the rules it keeps, what it decided.")}
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {shown.map(({ entry, snippet }) => {
                  const Icon = KIND_ICON[entry.kind];
                  return (
                    <li key={entry.id}>
                      <button type="button" onClick={() => setPicked({ kind: "entry", id: entry.id })} aria-current={current?.id === entry.id} className={cn("flex w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-start transition-colors", current?.id === entry.id ? "bg-accent" : "hover:bg-accent/60")}>
                        <span className="flex items-center gap-1.5">
                          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.title}</span>
                          {entry.pinned ? <PinIcon className="size-3.5 shrink-0 text-primary" aria-label={t("Pinned")} /> : null}
                          {entry.channel_id === null && onChannel ? <span className="shrink-0 rounded bg-muted px-1 text-2xs text-muted-foreground">{t("Organization")}</span> : null}
                        </span>
                        <span className="line-clamp-2 text-xs text-muted-foreground">{snippet !== null ? plain(snippet) : entry.kind === "file" ? entry.attachment?.name : plain(entry.body)}</span>
                        <span className="text-2xs text-muted-foreground/80">
                          {nameOf(entry.updated_by)} · {when(entry.updated_at)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
        <section className="relative flex min-w-0 flex-1 flex-col">
          <Button size="icon-sm" variant="ghost" className="absolute end-3 top-3 z-10" aria-label={t("Close")} title={t("Close")} onClick={onClose}>
            <XIcon />
          </Button>
          {picked?.kind === "new" ? (
            <EntryEditor
              key="new"
              title={writes ? t("Add to context") : t("Suggest an entry")}
              hint={writes ? null : t("Owners and admins write the organization's context. Your entry waits in Proposed until one of them takes it in.")}
              initial={{ title: "", body: "", kind: "note", pinned: false }}
              pinRoom={PINNED_MAX - pinned}
              canPin={writes}
              onCancel={() => setPicked(null)}
              onSave={async (draft) => {
                const made = await hub().addContext(scope, { ...draft, proposed: !writes }, idempotency());
                changed();
                if (!writes) setStatus("proposed");
                setPicked({ kind: "entry", id: made.id });
              }}
            />
          ) : current ? (
            <EntryView key={current.id} entry={current} me={me} manages={manages} writes={current.channel_id === null ? manages : true} pinRoom={PINNED_MAX - pinnedSize(active.items ?? [], current.id)} nameOf={nameOf} version={seen} onChanged={changed} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
              <BookOpenIcon className="size-10 text-muted-foreground/60" />
              <p className="max-w-sm text-sm text-muted-foreground">{t("Pick an entry to read it, see where it came from and every version of it.")}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

interface Draft {
  title: string;
  body: string;
  kind: Exclude<ContextKind, "file">;
  pinned: boolean;
}

function EntryEditor({ title, hint, initial, canPin, pinRoom, onCancel, onSave, file = false }: { title: string; hint: string | null; initial: Draft; canPin: boolean; pinRoom: number; onCancel: () => void; onSave: (draft: Draft) => Promise<void>; file?: boolean }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const tooBig = draft.pinned && draft.body.length > pinRoom;
  const valid = draft.title.trim() !== "" && (file || draft.body.trim() !== "") && !tooBig;
  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSave({ ...draft, title: draft.title.trim() });
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-8 pt-8 pb-4">
        <h3 className="text-xl font-semibold">{title}</h3>
        {hint ? <p className="-mt-2 text-sm text-muted-foreground">{hint}</p> : null}
        {!file ? (
          <div className="flex gap-1.5" role="radiogroup" aria-label={t("Kind")}>
            {KINDS.map(({ kind, label, Icon }) => (
              <button key={kind} type="button" role="radio" aria-checked={draft.kind === kind} onClick={() => setDraft({ ...draft, kind })} className={cn("flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors", draft.kind === kind ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground")}>
                <Icon className="size-3.5" /> {label()}
              </button>
            ))}
          </div>
        ) : null}
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t("Title")}</span>
          <Input value={draft.title} maxLength={120} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder={t("How we version the API")} autoFocus />
        </label>
        {!file ? (
          <label className="flex min-h-0 flex-1 flex-col gap-1.5">
            <span className="text-sm font-medium">{t("What an agent should know")}</span>
            <Textarea value={draft.body} maxLength={20_000} onChange={(event) => setDraft({ ...draft, body: event.target.value })} placeholder={t("Markdown works. Write it as you would tell a new colleague.")} className="min-h-60 flex-1 font-mono text-xs" />
            <span className="self-end text-2xs text-muted-foreground tabular-nums">{draft.body.length.toLocaleString()} / 20,000</span>
          </label>
        ) : null}
        {canPin ? (
          <label className="flex items-start gap-2.5 rounded-lg border p-3">
            <input type="checkbox" checked={draft.pinned} onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })} className="mt-0.5 size-4 accent-primary" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{t("Pin it")}</span>
              <span className="text-xs text-muted-foreground">{tooBig ? t("Too long to pin: {room} characters of pinned context are left.", { room: Math.max(0, pinRoom).toLocaleString() }) : t("Every room gets it in whole, without searching. Keep pinned entries short.")}</span>
            </span>
          </label>
        ) : null}
        {problem ? <p className="text-sm text-destructive-foreground">{problem}</p> : null}
      </div>
      <div className="flex justify-end gap-2 border-t px-8 py-4">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          {t("Cancel")}
        </Button>
        <Button type="submit" disabled={!valid || busy}>
          {busy ? <Spinner size="sm" /> : <CheckIcon />} {t("Save")}
        </Button>
      </div>
    </form>
  );
}

function sourceOf(entry: ContextEntry): string | null {
  const source = entry.source;
  if (!source) return null;
  const by = source.by === "agent" ? t("suggested by an agent") : null;
  const where = source.room_id ? t("from a room") : source.message_id ? t("from a chat message") : null;
  return [where, by].filter(Boolean).join(", ") || null;
}

function EntryView({ entry, me, manages, writes, pinRoom, nameOf, version, onChanged }: { entry: ContextEntry; me: string; manages: boolean; writes: boolean; pinRoom: number; nameOf: (account: string) => string; version: number; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const history = useContextHistory(showHistory ? entry.id : null, version + entry.version);
  const Icon = KIND_ICON[entry.kind];
  // The organization's context is put away by owners and admins; a channel's also by the author.
  const archives = entry.channel_id === null ? manages : entry.created_by === me || manages;

  const change = async (body: Parameters<ReturnType<typeof hub>["changeContext"]>[1]) => {
    setBusy(true);
    setProblem(null);
    try {
      await hub().changeContext(entry.id, body);
      onChanged();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <EntryEditor
        title={t("Edit entry")}
        hint={null}
        file={entry.kind === "file"}
        initial={{ title: entry.title, body: entry.body, kind: entry.kind === "file" ? "note" : entry.kind, pinned: entry.pinned }}
        canPin
        pinRoom={pinRoom}
        onCancel={() => setEditing(false)}
        onSave={async (draft) => {
          const body: { title?: string; body?: string; pinned?: boolean } = {};
          if (draft.title !== entry.title) body.title = draft.title;
          if (entry.kind !== "file" && draft.body !== entry.body) body.body = draft.body;
          if (draft.pinned !== entry.pinned) body.pinned = draft.pinned;
          if (Object.keys(body).length > 0) await hub().changeContext(entry.id, body);
          onChanged();
          setEditing(false);
        }}
      />
    );
  }

  const origin = sourceOf(entry);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pt-8 pb-6">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1 rounded-full border px-2 py-0.5">
            <Icon className="size-3.5" /> {kindLabel(entry.kind)}
          </span>
          {entry.pinned ? (
            <span className="flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-primary">
              <PinIcon className="size-3.5" /> {t("Pinned")}
            </span>
          ) : null}
          {entry.status === "proposed" ? <span className="rounded-full bg-warning/15 px-2 py-0.5 text-warning">{t("Proposed")}</span> : null}
          {entry.status === "archived" ? <span className="rounded-full bg-muted px-2 py-0.5">{t("Archived")}</span> : null}
        </div>
        <h3 className="mt-3 pe-10 text-2xl font-semibold tracking-tight">{entry.title}</h3>
        <p className="mt-1.5 text-xs text-muted-foreground">
          {t("Added by {name}", { name: nameOf(entry.created_by) })} · {when(entry.created_at)}
          {origin ? ` · ${origin}` : ""}
          {entry.version > 1 ? ` · ${t("changed by {name}", { name: nameOf(entry.updated_by) })} · ${when(entry.updated_at)}` : ""}
        </p>
        <div className="mt-6">{entry.kind === "file" && entry.attachment ? <Attachments items={[entry.attachment]} /> : <Markdown text={entry.body} />}</div>
        {showHistory ? (
          <div className="mt-8 flex flex-col gap-2">
            <h4 className="text-sm font-semibold">{t("Versions")}</h4>
            {history === null ? (
              <Spinner />
            ) : (
              <ol className="flex flex-col gap-2">
                {history.map((revision) => (
                  <li key={revision.version} className="rounded-lg border p-3">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{t("Version {n}", { n: revision.version })}</span>
                      <span>
                        {nameOf(revision.edited_by)} · {when(revision.edited_at)}
                      </span>
                      <span className="flex-1" />
                      {revision.version !== entry.version && writes ? (
                        <Button size="xs" variant="ghost" disabled={busy} onClick={() => void change({ title: revision.title, ...(entry.kind === "file" ? {} : { body: revision.body }), pinned: revision.pinned })}>
                          {t("Restore this version")}
                        </Button>
                      ) : revision.version === entry.version ? (
                        <span className="text-2xs">{t("Current")}</span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-sm font-medium">{revision.title}</p>
                    <p className="mt-0.5 line-clamp-3 text-xs whitespace-pre-wrap text-muted-foreground">{revision.body}</p>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : null}
        {problem ? <p className="mt-4 text-sm text-destructive-foreground">{problem}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t px-8 py-4">
        <Button variant="ghost" size="sm" onClick={() => setShowHistory((now) => !now)} aria-pressed={showHistory}>
          <HistoryIcon /> {t("Versions")}
        </Button>
        <span className="flex-1" />
        {entry.status === "proposed" ? (
          writes ? (
            <>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void change({ status: "archived" })}>
                <XIcon /> {t("Decline")}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => void change({ status: "active" })}>
                <CheckIcon /> {t("Take it in")}
              </Button>
            </>
          ) : null
        ) : (
          <>
            {entry.status === "archived" ? (
              writes ? (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void change({ status: "active" })}>
                  <ArchiveRestoreIcon /> {t("Bring back")}
                </Button>
              ) : null
            ) : (
              <>
                {archives ? (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void change({ status: "archived" })}>
                    <ArchiveIcon /> {t("Archive")}
                  </Button>
                ) : null}
                {writes ? (
                  <>
                    <Button variant="ghost" size="sm" disabled={busy || (!entry.pinned && entry.body.length > pinRoom)} title={!entry.pinned && entry.body.length > pinRoom ? t("Too long to pin: {room} characters of pinned context are left.", { room: Math.max(0, pinRoom).toLocaleString() }) : undefined} onClick={() => void change({ pinned: !entry.pinned })}>
                      {entry.pinned ? <PinOffIcon /> : <PinIcon />} {entry.pinned ? t("Unpin") : t("Pin")}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                      <PencilIcon /> {t("Edit")}
                    </Button>
                  </>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
