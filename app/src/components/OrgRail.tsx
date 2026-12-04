// The organizations down the left edge: one's own private rooms first, then each organization (ADR 0021).
import { PlusIcon } from "lucide-react";
import type { OrganizationView } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { LogoMark } from "./LogoMark";

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((word) => [...word][0] ?? "").join("").toUpperCase();

function Tile({ label, selected, onClick, children }: { label: string; selected: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-current={selected || undefined}
      onClick={onClick}
      className={cn(
        "no-drag flex size-9 shrink-0 items-center justify-center rounded-xl text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "bg-foreground text-background" : "bg-sidebar-row-hover text-sidebar-foreground hover:bg-sidebar-row-selected",
      )}
    >
      {children}
    </button>
  );
}

export function OrgRail({ organizations, selected, mac, onSelect, onAdd }: { organizations: OrganizationView[]; selected: string | null; mac: boolean; onSelect: (id: string | null) => void; onAdd: () => void }) {
  return (
    <nav aria-label={t("Organizations")} className={cn("drag-region flex h-full w-14 shrink-0 flex-col items-center gap-2 overflow-y-auto border-e border-sidebar-border bg-sidebar py-2", mac && "w-[5.5rem] pt-11")}>
      <Tile label={t("My sessions")} selected={selected === null} onClick={() => onSelect(null)}>
        <LogoMark className="size-4" />
      </Tile>
      <span className="h-px w-6 shrink-0 bg-sidebar-border" />
      {organizations.map(({ organization }) => (
        <Tile key={organization.id} label={organization.name} selected={selected === organization.id} onClick={() => onSelect(organization.id)}>
          {initials(organization.name)}
        </Tile>
      ))}
      <button type="button" title={t("Create or join an organization")} aria-label={t("Create or join an organization")} onClick={onAdd} className="no-drag flex size-9 shrink-0 items-center justify-center rounded-xl border border-dashed text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring">
        <PlusIcon className="size-4" />
      </button>
    </nav>
  );
}
