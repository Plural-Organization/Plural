// People in an organization: their avatar with how they are (online, idle, do not disturb), and the
// card that opens on a click, with the banner, the about and the status they set (ADR 0026).
import { Popover } from "@base-ui/react/popover";
import { PencilIcon } from "lucide-react";
import type { ReactElement } from "react";
import type { OrgMember, Presence, Profile } from "@plural/client";
import { lang, t } from "~/i18n";
import { cn } from "~/lib/utils";
import { orbFor } from "../chat/Timeline";
import { Button } from "../ui/button";

export const PRESENCE_DOT: Record<Presence, string> = {
  online: "bg-success",
  idle: "bg-warning",
  dnd: "bg-destructive",
  invisible: "bg-muted-foreground/60",
  offline: "bg-muted-foreground/60",
};

export const PRESENCE_LABEL: Record<Presence, string> = {
  online: "Online",
  idle: "Idle",
  dnd: "Do not disturb",
  invisible: "Invisible",
  offline: "Offline",
};

/** The name a person goes by here: their nickname in the organization, else their profile's. */
export function nameOf(account: string, members: readonly OrgMember[], profiles: Record<string, Profile>): string {
  return members.find((member) => member.account_id === account)?.name || profiles[account]?.display_name || account;
}

/** The dot at an avatar's corner. Its ring takes `--ring-bg`, the colour behind the avatar. */
export function PresenceDot({ presence, size = 10, className }: { presence: Presence; size?: number; className?: string }) {
  const away = presence === "offline" || presence === "invisible";
  return (
    <span
      role="img"
      aria-label={t(PRESENCE_LABEL[presence])}
      title={t(PRESENCE_LABEL[presence])}
      style={{ width: size, height: size, boxShadow: `0 0 0 ${Math.max(2, Math.round(size / 4))}px var(--ring-bg, var(--sidebar))${away ? ", inset 0 0 0 " + Math.max(2, Math.round(size / 4)) + "px var(--color-muted-foreground)" : ""}` }}
      className={cn("absolute -end-px -bottom-px rounded-full", away ? "bg-(--ring-bg,var(--sidebar))" : PRESENCE_DOT[presence], className)}
    />
  );
}

/** A picture, or the person's orb with their initial. */
export function PersonAvatar({ profile, account, name, size = 32, presence, className }: { profile: Profile | undefined; account: string; /** The name it stands for here, a nickname if there is one. */ name?: string; size?: number; presence?: Presence | null; className?: string }) {
  const initial = [...(name || profile?.display_name || account).trim()][0]?.toUpperCase() ?? "?";
  const dot = Math.max(8, Math.round(size * 0.32));
  return (
    <span className={cn("relative inline-flex shrink-0", className)} style={{ width: size, height: size }}>
      {profile?.avatar ? (
        <img src={profile.avatar} alt="" className="size-full rounded-full object-cover" />
      ) : (
        <span aria-hidden className="flex size-full items-center justify-center rounded-full font-semibold text-white/90 shadow-[inset_0_1px_1px_rgb(255_255_255/35%)]" style={{ ...orbFor(account), fontSize: size * 0.4 }}>
          {initial}
        </span>
      )}
      {presence ? <PresenceDot presence={presence} size={dot} /> : null}
    </span>
  );
}

function since(iso: string): string {
  return new Intl.DateTimeFormat(lang(), { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

/** The card: banner, avatar, names, status, about and how long they have been here. */
export function ProfileCard({ profile, member, account, mine, onEdit }: { profile: Profile | undefined; member: OrgMember | undefined; account: string; mine: boolean; onEdit?: () => void }) {
  const display = profile?.display_name ?? account;
  const nick = member?.name && member.name !== display ? member.name : null;
  const status = profile?.custom_status;
  return (
    <div className="w-[18.5rem] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]">
      <div className="h-[3.75rem]" style={{ background: profile?.banner_color ?? "#743ed8" }} />
      <div className="relative px-4 pb-4">
        <div className="-mt-9 flex items-end justify-between">
          <PersonAvatar profile={profile} account={account} name={nick ?? display} size={72} presence={profile?.presence ?? "offline"} className="rounded-full ring-[5px] ring-popover [--ring-bg:var(--color-popover)]" />
          {mine && onEdit ? (
            <Button size="xs" variant="secondary" onClick={onEdit}>
              <PencilIcon /> {t("Edit profile")}
            </Button>
          ) : null}
        </div>
        {status?.text || status?.emoji ? (
          <p className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 py-1 text-xs">
            {status.emoji ? <span>{status.emoji}</span> : null}
            <span className="truncate">{status.text}</span>
          </p>
        ) : null}
        <div className="mt-2 rounded-lg bg-muted/40 p-3">
          <p className="truncate text-lg leading-tight font-semibold">{nick ?? display}</p>
          <p className="truncate text-xs text-muted-foreground">
            {[nick ? display : null, profile?.pronouns].filter(Boolean).join(" · ") || t(PRESENCE_LABEL[profile?.presence ?? "offline"])}
          </p>
          {profile?.about ? (
            <>
              <p className="mt-3 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{t("About me")}</p>
              <p className="mt-1 text-sm whitespace-pre-wrap">{profile.about}</p>
            </>
          ) : null}
          {member ? (
            <>
              <p className="mt-3 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{t("Member since")}</p>
              <p className="mt-1 text-xs">{since(member.joined_at)}</p>
              <p className="mt-3 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{t("Role")}</p>
              <span className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-background/60 px-2 py-0.5 text-xs">
                <span className={cn("size-2 rounded-full", member.role === "owner" ? "bg-warning" : member.role === "admin" ? "bg-destructive" : "bg-muted-foreground")} />
                {t(member.role === "owner" ? "Owner" : member.role === "admin" ? "Admin" : "Member")}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Wraps something clickable so that it opens the person's card beside it. */
export function PersonPopover({ trigger, side = "right", ...card }: { trigger: ReactElement; side?: "right" | "left" | "top" | "bottom" } & Parameters<typeof ProfileCard>[0]) {
  return (
    <Popover.Root>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner side={side} align="start" sideOffset={10} className="z-[130]">
          <Popover.Popup className="origin-(--transform-origin) outline-none transition-[opacity,scale] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
            <ProfileCard {...card} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
