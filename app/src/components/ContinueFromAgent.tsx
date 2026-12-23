// Another agent's session on this computer (Claude Code, Codex, pi), picked to continue in a new
// Plural session: grouped by the folder it worked in, the folder chosen in New session first.
import type { ForeignSession } from "@plural/client";
import { FolderIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "~/i18n";
import { FOREIGN_AGENTS, foreignAgent, NOT_YET } from "~/lib/foreign-agents";
import { groupByFolder } from "~/lib/foreign-folders";
import { agoPhrase, folderName } from "~/platform";
import { canonicalFolder } from "~/state/rooms";
import { moveBetweenRows, PastRow } from "./FolderSessions";
import { ProviderLogo } from "./ProviderLogo";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { ListSkeleton } from "./ui/skeleton";
import { Tip } from "./ui/tip";

export function ContinueFromAgent({ sessions, folder, load, onPick, onClose }: {
  /** The newest of each agent's sessions, as the app already has them. */
  sessions: readonly ForeignSession[];
  /** The folder chosen in New session: its sessions come first, all of them, however old. */
  folder: string | null;
  load: (folder: string) => Promise<ForeignSession[]>;
  onPick: (item: ForeignSession) => void;
  onClose: () => void;
}) {
  const first = folder === null ? null : canonicalFolder(folder);
  const [more, setMore] = useState<ForeignSession[]>([]);
  const [loading, setLoading] = useState(first !== null);
  useEffect(() => {
    if (folder === null) return;
    let gone = false;
    // The list only grows: one that cannot be looked through still shows what the app has.
    void load(folder)
      .then((found) => !gone && setMore(found), () => {})
      .finally(() => !gone && setLoading(false));
    return () => {
      gone = true;
    };
  }, [folder, load]);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const words = query.trim().toLocaleLowerCase();
  const matches = (item: ForeignSession) => words === "" || `${item.title} ${item.folder} ${foreignAgent(item.source).name}`.toLocaleLowerCase().includes(words);
  const groups = groupByFolder([...sessions, ...more].filter(matches), first);
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    // Enter in the search box takes the first match, as in a command palette.
    if (event.key === "Enter" && event.target instanceof HTMLInputElement && groups[0] !== undefined) {
      event.preventDefault();
      onPick(groups[0].items[0]!);
      return;
    }
    moveBetweenRows(event, list.current);
  };
  const names = Object.values(FOREIGN_AGENTS).map((agent) => agent.name).join(", ");

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Continue from another agent")}</DialogTitle>
          <DialogDescription>{t("Pick a conversation from {agents} on this computer. It comes along with its history, and your agent carries on from there.", { agents: names })}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-col gap-3" onKeyDown={keys}>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              autoFocus
              size="sm"
              className="ps-6"
              type="search"
              value={query}
              aria-label={t("Search sessions of other agents")}
              placeholder={t("Search by prompt, folder or agent")}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
          <div ref={list} className="-mx-2 flex max-h-[min(26rem,55dvh)] flex-col overflow-y-auto overscroll-contain">
            {groups.map((group) => (
              <section key={group.folder} aria-label={folderName(group.folder)} className="flex flex-col gap-0.5 pb-2">
                {/* Sticky, so a long folder still says whose sessions these are. */}
                <h3 className="sticky top-0 z-10 flex items-center gap-1.5 bg-popover px-2 py-1 text-2xs font-medium text-muted-foreground" title={group.folder}>
                  <FolderIcon className="size-3.5 shrink-0" />
                  <span className="truncate text-foreground/80">{folderName(group.folder)}</span>
                  {group.folder === first ? <span className="shrink-0 rounded-full bg-primary/12 px-1.5 text-primary">{t("chosen")}</span> : null}
                  <span className="ms-auto shrink-0 tabular-nums">{group.items.length}</span>
                </h3>
                {group.items.map((item) => (
                  <PastRow
                    key={item.id}
                    icon={<ProviderLogo id={foreignAgent(item.source).logo} label={foreignAgent(item.source).name} size={28} />}
                    title={item.title}
                    note={`${foreignAgent(item.source).name} · ${agoPhrase(item.updated_at)}`}
                    onClick={() => onPick(item)}
                  />
                ))}
              </section>
            ))}
            {loading && total === 0 ? <ListSkeleton rows={3} label={t("Looking for sessions of other agents…")} /> : null}
            {!loading && total === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                {words === "" ? t("No sessions of other agents on this computer yet.") : t("No sessions match.")}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-2 border-t pt-3 text-2xs text-muted-foreground">
            <span className="shrink-0">{t("Not available yet")}</span>
            <span className="flex items-center gap-1">
              {NOT_YET.map((agent) => (
                <Tip key={agent.logo} label={t("{agent} sessions cannot be continued yet", { agent: agent.name })}>
                  <span tabIndex={0} aria-label={t("{agent} sessions cannot be continued yet", { agent: agent.name })} className="rounded-md opacity-45 grayscale outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <ProviderLogo id={agent.logo} label={agent.name} size={20} />
                  </span>
                </Tip>
              ))}
            </span>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
