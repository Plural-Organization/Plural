// Where the Changes tab works: which repository of the session's folder, and on which branch. Both are
// menus with a filter. A repository with changes shows what kind and how many, and those come first.
import { CheckIcon, ChevronDownIcon, CloudIcon, FolderGit2Icon, GitBranchIcon, PlusIcon, SquareDotIcon, SquareMinusIcon, SquarePlusIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { agoPhrase, reason, shell, type Branch, type Repository, type RepositoryState } from "~/platform";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSearchInput, MenuTrigger } from "../ui/menu";

const STATES: Record<Exclude<RepositoryState, "clean">, { icon: LucideIcon; tone: string; label: string }> = {
  conflict: { icon: TriangleAlertIcon, tone: "text-destructive-foreground", label: "Conflicts" },
  modified: { icon: SquareDotIcon, tone: "text-warning-foreground", label: "Modified" },
  added: { icon: SquarePlusIcon, tone: "text-diff-addition-foreground", label: "Added" },
  deleted: { icon: SquareMinusIcon, tone: "text-diff-deletion-foreground", label: "Deleted" },
  unreadable: { icon: TriangleAlertIcon, tone: "text-muted-foreground", label: "Git cannot read it" },
};

/** Rows past this many are reached by the filter. */
const SHOWN = 100;

const TRIGGER =
  "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 font-mono text-xs outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent disabled:pointer-events-none disabled:opacity-60";

function matching<Item extends { name: string }>(items: Item[], query: string): Item[] {
  const asked = query.trim().toLowerCase();
  return asked === "" ? items : items.filter((item) => item.name.toLowerCase().includes(asked));
}

/** The repositories that match, as the menu lists them: those that need a look, then the rest. */
export function grouped(repositories: Repository[], query: string): { changed: Repository[]; clean: Repository[] } {
  const found = matching(repositories, query);
  return { changed: found.filter((item) => item.state !== "clean"), clean: found.filter((item) => item.state === "clean") };
}

/** The branches that match, and the name a new one would get when no branch has it. */
export function offered(branches: Branch[], query: string): { found: Branch[]; fresh: string | null } {
  // Git takes no spaces in a name; a typed title becomes one.
  const name = query.trim().replace(/\s+/g, "-");
  // A remote's branch is switched to, not made again under its name from somewhere else.
  const taken = branches.some((branch) => branch.name === name || (branch.remote && branch.name.endsWith(`/${name}`)));
  return { found: matching(branches, query), fresh: name === "" || taken ? null : name };
}

function FilteredMenu({ open, onOpen, trigger, label, placeholder, query, onQuery, onEnter, busy = false, children }: { open: boolean; onOpen: (open: boolean) => void; trigger: ReactNode; label: string; placeholder: string; query: string; onQuery: (query: string) => void; onEnter: () => void; busy?: boolean; children: ReactNode }) {
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (next) onQuery("");
        onOpen(next);
      }}
    >
      {trigger}
      <MenuPopup align="start" aria-label={label} className="w-(--anchor-width) min-w-64">
        <MenuSearchInput
          autoFocus
          busy={busy}
          value={query}
          aria-label={placeholder}
          placeholder={placeholder}
          onChange={(event) => onQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onEnter();
          }}
        />
        <div className="max-h-[min(22rem,calc(var(--available-height)-3.5rem))] overflow-y-auto overscroll-contain">{children}</div>
      </MenuPopup>
    </Menu>
  );
}

export function RepositoryMenu({ repositories, active, onPick, onOpen }: { repositories: Repository[]; active: Repository; onPick: (path: string) => void; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { changed, clean } = grouped(repositories, query);
  const others = repositories.filter((item) => item.state !== "clean" && item.path !== active.path).length;
  const pick = (item: Repository) => {
    setOpen(false);
    onPick(item.path);
  };
  const row = (item: Repository) => {
    const state = item.state === "clean" ? null : STATES[item.state];
    return (
      <MenuItem key={item.path} onClick={() => pick(item)} title={item.branch === null ? item.name : `${item.name} · ${item.branch}`}>
        <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", item.path === active.path && "font-semibold")}>{item.name}</span>
        {item.path === active.path ? <CheckIcon aria-label={t("Selected")} className="size-3.5" /> : null}
        {state !== null ? (
          <span className={cn("flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums", state.tone)}>
            {item.changed > 0 ? item.changed : null}
            <state.icon aria-label={t(state.label)} className="size-3.5" />
          </span>
        ) : null}
      </MenuItem>
    );
  };
  return (
    <FilteredMenu
      open={open}
      onOpen={(next) => {
        setOpen(next);
        if (next) onOpen();
      }}
      label={t("Repositories")}
      placeholder={t("Select a repository…")}
      query={query}
      onQuery={setQuery}
      onEnter={() => {
        const first = changed[0] ?? clean[0];
        if (first !== undefined) pick(first);
      }}
      trigger={
        <MenuTrigger className={cn(TRIGGER, "w-full")} title={t("Switch the repository")}>
          <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-medium">{active.name}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          {others > 0 ? (
            <span title={t("{count} more with changes", { count: others })} className="ms-auto flex shrink-0 items-center gap-1 text-2xs text-warning-foreground tabular-nums">
              +{others}
              <SquareDotIcon aria-label={t("{count} more with changes", { count: others })} className="size-3.5" />
            </span>
          ) : null}
        </MenuTrigger>
      }
    >
      {changed.length > 0 ? (
        <MenuGroup>
          <MenuGroupLabel>{t("With changes")}</MenuGroupLabel>
          {changed.map(row)}
        </MenuGroup>
      ) : null}
      {clean.length > 0 ? (
        <MenuGroup>
          {changed.length > 0 ? <MenuGroupLabel>{t("No changes")}</MenuGroupLabel> : null}
          {clean.map(row)}
        </MenuGroup>
      ) : null}
      {changed.length + clean.length === 0 ? <Nothing text={t("No repository with that name")} /> : null}
    </FilteredMenu>
  );
}

export function BranchMenu({ room, repo, current, disabled, onSwitch, onCreate }: { room: string; repo: string; current: string | null; disabled: boolean; onSwitch: (branch: Branch) => void; onCreate: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [branches, setBranches] = useState<Branch[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { found, fresh } = offered(branches ?? [], query);
  const load = async () => {
    try {
      setBranches(await shell().gitBranches(room, repo));
      setProblem(null);
    } catch (caught) {
      setProblem(reason(caught));
    }
  };
  const pick = (branch: Branch) => {
    setOpen(false);
    if (branch.remote || branch.name !== current) onSwitch(branch);
  };
  const create = (name: string) => {
    setOpen(false);
    onCreate(name);
  };
  return (
    <FilteredMenu
      open={open}
      onOpen={(next) => {
        setOpen(next);
        if (next) void load();
      }}
      label={t("Branches")}
      placeholder={t("Find or create a branch…")}
      query={query}
      onQuery={setQuery}
      busy={branches === null && problem === null}
      onEnter={() => {
        if (found[0] !== undefined) pick(found[0]);
        else if (fresh !== null && branches !== null) create(fresh);
      }}
      trigger={
        <MenuTrigger className={TRIGGER} disabled={disabled} title={current ?? t("Switch the branch")}>
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{current ?? t("Detached")}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
        </MenuTrigger>
      }
    >
      {problem !== null ? <Nothing text={problem} /> : null}
      {found.slice(0, SHOWN).map((branch) => (
        <MenuItem key={branch.ref} onClick={() => pick(branch)} title={branch.name}>
          <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", !branch.remote && branch.name === current && "font-semibold")}>{branch.name}</span>
          {!branch.remote && branch.name === current ? <CheckIcon aria-label={t("Selected")} className="size-3.5" /> : null}
          {branch.remote ? <CloudIcon aria-label={t("Only on the remote")} className="size-3.5" /> : null}
          <span className="shrink-0 text-2xs text-muted-foreground">{agoPhrase(branch.at)}</span>
        </MenuItem>
      ))}
      {found.length > SHOWN ? <Nothing text={t("{count} more: type to find them", { count: found.length - SHOWN })} /> : null}
      {fresh !== null && branches !== null ? (
        <MenuItem onClick={() => create(fresh)}>
          <PlusIcon />
          <span className="min-w-0 truncate text-xs">{t("Create the branch {name}", { name: fresh })}</span>
        </MenuItem>
      ) : null}
      {branches !== null && found.length === 0 && fresh === null ? <Nothing text={t("No branches yet")} /> : null}
    </FilteredMenu>
  );
}

function Nothing({ text }: { text: string }) {
  return <p className="px-2 py-2 text-xs text-pretty text-muted-foreground">{text}</p>;
}
