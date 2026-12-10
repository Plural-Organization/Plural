// People in an organization: their avatar with how they are (online, idle, do not disturb), and the
// card that opens on a click, with the banner, the about and the status they set (ADR 0026).
import { Popover } from "@base-ui/react/popover";
import { PencilIcon } from "lucide-react";
import { createContext, use, type ReactElement, type ReactNode } from "react";
import { PLURAL_ACCOUNT, type OrgMember, type Presence, type Profile } from "@plural/client";
import { lang, t } from "~/i18n";
import { cn } from "~/lib/utils";
import { orbFor } from "../chat/Timeline";
import { LogoMark } from "../LogoMark";
import { Button } from "../ui/button";
import { HoloCard } from "./holo/HoloCard";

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
  if (account === PLURAL_ACCOUNT) return "Plural";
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
/** The people of the organization on screen, as it shows them; a face drawn without a profile of its own takes theirs. */
export const OrgProfiles = createContext<Record<string, Profile>>({});

export function PersonAvatar({ profile: given, account, name, size = 32, presence, ring, className }: { profile: Profile | undefined; account: string; /** The name it stands for here, a nickname if there is one. */ name?: string; size?: number; presence?: Presence | null; /** A ring round it in this colour, as on a card. */ ring?: string; className?: string }) {
  const known = use(OrgProfiles);
  const profile = given ?? known[account];
  const initial = [...(name || profile?.display_name || account).trim()][0]?.toUpperCase() ?? "?";
  const dot = Math.max(8, Math.round(size * 0.32));
  if (account === PLURAL_ACCOUNT) {
    return (
      <span role="img" aria-label="Plural" className={cn("inline-flex shrink-0 items-center justify-center rounded-[28%] bg-foreground text-background", className)} style={{ width: size, height: size }}>
        <LogoMark className="w-[62%]" />
      </span>
    );
  }
  return (
    <span className={cn("relative inline-flex shrink-0", className)} style={{ width: size, height: size, ...(ring ? { boxShadow: `0 0 0 ${Math.round(size / 14)}px ${ring}`, ["--ring-bg" as string]: ring } : {}) }}>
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

/** How a person shows in an organization: their profile with what they set for it on top. */
export function asShown(profile: Profile | undefined, member: OrgMember | undefined): Profile | undefined {
  if (profile === undefined || member === undefined) return profile;
  return { ...profile, avatar: member.avatar ?? profile.avatar ?? null, pronouns: member.pronouns ?? profile.pronouns ?? null, about: member.about ?? profile.about ?? null };
}

function light(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The card: banner, avatar, names, status, about and how long they have been here. A theme paints it. */
function PlainCard({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("relative", className)}>{children}</div>;
}

export function ProfileCard({ profile, member, account, mine, onEdit, large = false }: { profile: Profile | undefined; member: OrgMember | undefined; account: string; mine: boolean; onEdit?: () => void; large?: boolean }) {
  const display = profile?.display_name ?? account;
  const nick = member?.name && member.name !== display ? member.name : null;
  const status = profile?.custom_status;
  const theme = profile?.theme ?? null;
  const dark = theme !== null && (light(theme[0]) + light(theme[1])) / 2 < 0.5;
  const ring = theme !== null ? theme[0] : "var(--color-popover)";
  const label = "text-2xs font-semibold tracking-wide uppercase opacity-70";
  // The large card, in the profile editor, turns and shines as a holographic card; the card that opens
  // beside a name stays still, to be read.
  const Shell = large ? HoloCard : PlainCard;
  return (
    <Shell className={cn(theme === null && "holo-plain", "overflow-hidden rounded-xl border text-popover-foreground shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]", large ? "w-[22rem]" : "w-[18.5rem]", theme === null && "bg-popover", theme !== null && (dark ? "text-white" : "text-zinc-900"))}>
      {theme !== null ? <div aria-hidden className="absolute inset-0" style={{ background: `linear-gradient(180deg, ${theme[0]}, ${theme[1]})` }} /> : null}
      <div className={cn("relative bg-cover bg-center", large ? "h-[7.5rem]" : "h-[3.75rem]")} style={{ backgroundColor: profile?.banner_color ?? "#743ed8", backgroundImage: profile?.banner_image ? `url("${profile.banner_image}")` : undefined }} />
      <div className="relative px-4 pb-4">
        <div className={cn("flex items-end justify-between", large ? "-mt-12" : "-mt-9")}>
          <PersonAvatar profile={profile} account={account} name={nick ?? display} size={large ? 92 : 72} presence={profile?.presence ?? "offline"} className="rounded-full" ring={ring} />
          {mine && onEdit ? (
            <Button size="xs" variant="secondary" onClick={onEdit}>
              <PencilIcon /> {t("Edit profile")}
            </Button>
          ) : null}
        </div>
        {status?.text || status?.emoji ? (
          <p className={cn("relative z-[4] mt-2 inline-flex max-w-full items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs", theme === null ? "bg-muted/60" : dark ? "bg-black/25" : "bg-white/50")}>
            {status.emoji ? <span>{status.emoji}</span> : null}
            <span className="truncate">{status.text}</span>
          </p>
        ) : null}
        <div className={cn("relative z-[4] mt-2 rounded-lg p-3", theme === null ? "bg-muted/40" : dark ? "bg-black/30" : "bg-white/55")}>
          <p className={cn("truncate leading-tight font-semibold", large ? "text-xl" : "text-lg")}>{nick ?? display}</p>
          <p className="truncate text-xs opacity-75">
            {[nick ? display : null, profile?.pronouns].filter(Boolean).join(" · ") || t(PRESENCE_LABEL[profile?.presence ?? "offline"])}
          </p>
          {profile?.about ? (
            <>
              <p className={cn("mt-3", label)}>{t("About me")}</p>
              <p className="mt-1 text-sm whitespace-pre-wrap">{profile.about}</p>
            </>
          ) : null}
          {member ? (
            <>
              <p className={cn("mt-3", label)}>{t("Member since")}</p>
              <p className="mt-1 text-xs">{since(member.joined_at)}</p>
              <p className={cn("mt-3", label)}>{t("Role")}</p>
              <span className={cn("mt-1 inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs", theme === null ? "bg-background/60" : dark ? "bg-black/25" : "bg-white/60")}>
                <span className={cn("size-2 rounded-full", member.role === "owner" ? "bg-warning" : member.role === "admin" ? "bg-destructive" : "bg-muted-foreground")} />
                {t(member.role === "owner" ? "Owner" : member.role === "admin" ? "Admin" : "Member")}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </Shell>
  );
}

/** Wraps something clickable so that it opens the person's card beside it. */
export function PersonPopover({ trigger, side = "right", ...card }: { trigger: ReactElement; side?: "right" | "left" | "top" | "bottom" } & Parameters<typeof ProfileCard>[0]) {
  // Plural has no card of a person.
  if (card.account === PLURAL_ACCOUNT) return trigger;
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
