// The organizations down the left edge: one's own private rooms first, then each organization (ADR 0021).
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import type { Organization, OrganizationView } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { LogoMark } from "./LogoMark";
import { Tip } from "./ui/tip";

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((word) => [...word][0] ?? "").join("").toUpperCase();

/** An organization's logo, or its initials. Only a picture held in the record itself is shown. */
// The hub keeps a logo as a link to its CDN; one not uploaded through it is still a `data:` URL.
const PICTURE = /^(data:image\/|https:\/\/)/;

export function OrgFace({ name, logo }: { name: string; logo?: Organization["logo"] }) {
  return logo && PICTURE.test(logo) ? <img src={logo} alt="" draggable={false} className="size-full object-cover" /> : <>{initials(name)}</>;
}

/** The bar at the edge says which one is open. */
function Tile({ label, selected, onClick, className, children, badge = 0 }: { label: string; selected: boolean; onClick: () => void; className?: string; children: React.ReactNode; badge?: number }) {
  return (
    <div className="group/tile relative flex w-full shrink-0 justify-center">
      <span aria-hidden className={cn("absolute start-0 top-1/2 w-1 -translate-y-1/2 rounded-e-full bg-sidebar-foreground transition-all duration-200", selected ? "h-8" : "h-0 group-hover/tile:h-5")} />
      <Tip label={label} side="right">
        <button
          type="button"
          aria-label={label}
          aria-current={selected || undefined}
          onClick={onClick}
          className={cn(
            "no-drag flex size-[41px] shrink-0 items-center rounded-xl justify-center overflow-hidden text-sm font-semibold outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-ring",
            selected ? "bg-primary text-primary-foreground" : "bg-foreground/8 text-sidebar-foreground hover:bg-primary hover:text-primary-foreground",
            className,
          )}
        >
          {children}
        </button>
      </Tip>
      {badge > 0 ? (
        <span aria-hidden className="pointer-events-none absolute -top-1 end-2.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-attention px-1 text-2xs font-semibold text-attention-contrast tabular-nums ring-3 ring-sidebar">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </div>
  );
}

export function OrgRail({ organizations, selected, onSelect, onAdd, waiting = {}, trouble = null, onRetry }: { organizations: OrganizationView[]; selected: string | null; onSelect: (id: string | null) => void; onAdd: () => void; /** Sessions waiting for you, by organization. */ waiting?: Record<string, number>; /** Why the list could not be read; shown as a tile that asks again. */ trouble?: string | null; onRetry?: () => void }) {
  return (
    <nav aria-label={t("Organizations")} className="drag-region flex min-h-0 w-[4.5rem] shrink-0 flex-col items-center gap-2 overflow-y-auto pt-2 pb-[4.375rem] [scrollbar-width:none]">
      {/* The tour lights the tiles, not the empty rail under them. */}
      <div data-tour="orgs" className="flex w-full shrink-0 flex-col items-center gap-2">
      <Tile label={t("My sessions")} selected={selected === null} onClick={() => onSelect(null)}>
        <LogoMark className="size-5" />
      </Tile>
      <span className="h-px w-8 shrink-0 bg-sidebar-border" />
      {organizations.map(({ organization }) => (
        <Tile key={organization.id} label={(waiting[organization.id] ?? 0) > 0 ? `${organization.name} · ${t("{count} waiting for you", { count: String(waiting[organization.id]) })}` : organization.name} selected={selected === organization.id} onClick={() => onSelect(organization.id)} badge={waiting[organization.id] ?? 0}>
          <OrgFace name={organization.name} logo={organization.logo} />
        </Tile>
      ))}
      {trouble !== null ? (
        <Tile label={t("Could not load your organizations: {reason}. Press to try again.", { reason: trouble })} selected={false} onClick={() => onRetry?.()} className="bg-warning/15 text-warning hover:bg-warning hover:text-black">
          <TriangleAlertIcon className="size-5" />
        </Tile>
      ) : null}
      <Tile label={t("Create or join an organization")} selected={false} onClick={onAdd}>
        <PlusIcon className="size-5" />
      </Tile>
      </div>
    </nav>
  );
}
