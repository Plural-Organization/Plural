// What was already done in a folder, when it is opened: Plural's own sessions there and every
// Claude Code, Codex or pi session that worked in it, to pick one up or start anew.
import { AlertTriangleIcon, ArrowRightIcon, FolderIcon, PlusIcon, SearchIcon } from "lucide-react";
import { ListSkeleton } from "./ui/skeleton";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ForeignSession } from "@plural/client";
import { t } from "~/i18n";
import { FOREIGN_AGENTS, foreignAgent } from "~/lib/foreign-agents";
import { agoPhrase, folderName } from "~/platform";
import { Avatar } from "./chat/Timeline";
import { ProviderLogo } from "./ProviderLogo";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

export interface FolderPast {
  folder: string;
  own: { room: string; title: string; updatedAt: string }[];
  foreign: ForeignSession[];
}

type Filter = "all" | "plural" | ForeignSession["source"];

// A list this long is easier to search than to scroll.
const SEARCH_FROM = 8;

export function FolderSessions({ past, onNew, onOpen, onClose, agent = null, loading = false, error = null }: {
  past: FolderPast;
  onNew: () => void;
  /** A Plural room, or another agent's session by its id ("codex:…"). */
  onOpen: (id: string) => void;
  onClose: () => void;
  /** The agent chosen now: another agent's session picked up here goes on with it, not with its own. */
  agent?: string | null;
  /** Other agents' sessions are still being looked for. */
  loading?: boolean;
  /** Looking for them failed: said, and nothing starts on its own. */
  error?: string | null;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const rows = [
    ...past.own.map((item) => ({ id: item.room, kind: "plural" as const, title: item.title, at: item.updatedAt })),
    ...past.foreign.map((item) => ({ id: item.id, kind: item.source, title: item.title, at: item.updated_at })),
  ].sort((x, y) => y.at.localeCompare(x.at));
  const kinds = (["plural", ...Object.keys(FOREIGN_AGENTS)] as Filter[]).filter((kind) => rows.some((row) => row.kind === kind));
  const words = query.trim().toLocaleLowerCase();
  const shown = rows.filter((row) => (filter === "all" || row.kind === filter) && (words === "" || row.title.toLocaleLowerCase().includes(words)));
  const label = (kind: Filter) => (kind === "all" ? t("All") : kind === "plural" ? "Plural" : foreignAgent(kind).name);
  const move = (event: KeyboardEvent<HTMLElement>) => moveBetweenRows(event, list.current);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate" title={past.folder}>{folderName(past.folder)}</span>
          </DialogTitle>
          <DialogDescription>{t("Pick up a session from this folder, or start a new one.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-col gap-3">
          <Button autoFocus className="h-10 justify-start rounded-xl" onClick={onNew}>
            <PlusIcon /> {t("New session")}
          </Button>
          {rows.length > SEARCH_FROM ? (
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                size="sm"
                className="ps-6"
                type="search"
                value={query}
                aria-label={t("Search sessions in this folder")}
                placeholder={t("Search sessions in this folder")}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={move}
              />
            </div>
          ) : null}
          {kinds.length > 1 ? (
            // A filter, not tabs: each chip says whether it is on.
            <div role="group" aria-label={t("Sessions by agent")} className="flex flex-wrap gap-1">
              {(["all", ...kinds] as Filter[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={filter === kind}
                  onClick={() => setFilter(kind)}
                  className="rounded-full border px-2.5 py-1 text-xs transition outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-foreground/30 aria-pressed:bg-foreground/8 aria-pressed:text-foreground text-muted-foreground hover:text-foreground"
                >
                  {label(kind)} <span className="text-foreground/50">{kind === "all" ? rows.length : rows.filter((row) => row.kind === kind).length}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div ref={list} onKeyDown={move} className="-mx-2 flex max-h-[min(24rem,50dvh)] flex-col gap-0.5 overflow-y-auto">
            {shown.map((row) => (
              <PastRow
                key={`${row.kind}:${row.id}`}
                icon={row.kind === "plural" ? <Avatar name={row.id} className="size-7" /> : <ProviderLogo id={foreignAgent(row.kind).logo} label={foreignAgent(row.kind).name} size={28} />}
                title={row.title}
                note={`${label(row.kind)} · ${agoPhrase(row.at)}${row.kind !== "plural" && agent ? ` · ${t("continues with {agent}", { agent })}` : ""}`}
                onClick={() => onOpen(row.id)}
              />
            ))}
            {loading ? (
              <ListSkeleton rows={3} label={t("Looking for sessions of other agents…")} />
            ) : null}
            {error ? (
              <p className="flex items-start gap-2 px-2 py-1.5 text-xs text-warning-foreground" role="alert">
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>{t("Could not look for other agents' sessions here: {error}", { error })}</span>
              </p>
            ) : null}
            {!loading && shown.length === 0 && rows.length > 0 ? <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("No sessions match.")}</p> : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** ↑ and ↓ move between the rows (`button[data-row]`) of `list`, as in a menu; Tab still leaves it. */
export function moveBetweenRows(event: KeyboardEvent<HTMLElement>, list: HTMLElement | null): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = [...(list?.querySelectorAll<HTMLButtonElement>("button[data-row]") ?? [])];
  if (buttons.length === 0) return;
  event.preventDefault();
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = at === -1 ? (step === 1 ? 0 : buttons.length - 1) : Math.min(buttons.length - 1, Math.max(0, at + step));
  buttons[next]?.focus();
  buttons[next]?.scrollIntoView({ block: "nearest" });
}

/** A past session to pick up: who ran it, what it was about, and when. */
export function PastRow({ icon, title, note, onClick }: { icon: ReactNode; title: string; note: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-row=""
      onClick={onClick}
      className="group flex min-w-0 shrink-0 items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 outline-none hover:bg-foreground/8 focus-visible:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {icon}
      <span className="min-w-0 flex-1">
        {/* A title is often the person's first prompt: two lines say what it was about. */}
        <span className="line-clamp-2 text-sm wrap-break-word" title={title}>
          {title}
        </span>
        <span className="block truncate text-2xs text-foreground/60">{note}</span>
      </span>
      <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100 group-focus-visible:opacity-100" />
    </button>
  );
}
