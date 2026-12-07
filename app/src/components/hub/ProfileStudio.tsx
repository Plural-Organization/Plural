// Editing how one shows (ADR 0026), full screen: the settings down the left, the card as others will
// see it in the middle over its own banner. One tab for the profile every organization sees, one for
// what this organization sees on top of it: a nickname, pronouns, a picture and an about of its own.
import { ImagePlusIcon, InfoIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CustomStatus, OrgMember, OrgProfileChange, Profile, ProfileChange } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { asShown, PersonAvatar, ProfileCard } from "./people";

export const BANNERS = ["#743ed8", "#5b6ee1", "#2f9e6e", "#d9822b", "#d6409f", "#c2410c", "#0e7490", "#27272a"];
const THEMES: [string, string][] = [
  ["#2a1650", "#743ed8"],
  ["#0b3d2e", "#2f9e6e"],
  ["#3b1d0b", "#d9822b"],
  ["#0f1f3d", "#3b82f6"],
  ["#fce7f3", "#c084fc"],
  ["#e0f2fe", "#93c5fd"],
  ["#fef3c7", "#fca5a5"],
  ["#18181b", "#52525b"],
];
const ABOUT_MAX = 190;

/** The picture cut from its centre to `width`×`height`, small enough for the hub to keep. */
export async function crop(file: File, width: number, height: number, limit: number): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.max(width / bitmap.width, height / bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const sw = width / scale;
  const sh = height / scale;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, width, height);
  bitmap.close();
  for (const quality of [0.88, 0.75, 0.6, 0.45]) {
    const webp = canvas.toDataURL("image/webp", quality);
    const data = webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", quality);
    if (data.length < limit) return data;
  }
  throw new Error(t("That picture is too detailed to keep. Try a simpler one."));
}

export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b px-5 py-4 last:border-b-0">
      <h3 className="text-sm font-semibold">{title}</h3>
      {hint ? <p className="-mt-1 text-xs text-muted-foreground">{hint}</p> : null}
      {children}
    </section>
  );
}

export function PictureTile({ label, picture, round, square, onPick, onClear }: { label: string; picture: ReactNode; round?: boolean; square?: boolean; onPick: (file: File) => void; onClear: (() => void) | null }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex items-center gap-3">
      <button type="button" aria-label={label} onClick={() => input.current?.click()} className={cn("group/tile relative flex shrink-0 items-center justify-center overflow-hidden border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring", round ? "size-20 rounded-full" : square ? "size-20 rounded-2xl" : "h-20 w-[12.5rem] rounded-xl")}>
        {picture}
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100">
          <ImagePlusIcon className="size-5" />
        </span>
      </button>
      <div className="flex flex-col gap-1.5">
        <Button type="button" size="sm" variant="secondary" onClick={() => input.current?.click()}>
          {t("Change")}
        </Button>
        {onClear ? (
          <Button type="button" size="sm" variant="ghost" onClick={onClear}>
            <Trash2Icon /> {t("Remove")}
          </Button>
        ) : null}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onPick(file);
        }}
      />
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function ProfileStudio({ me, member, organization, onSave, onClose }: {
  me: Profile;
  member: OrgMember | undefined;
  organization: string | null;
  onSave: (profile: ProfileChange, org: OrgProfileChange) => Promise<void>;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"main" | "org">("main");
  const [draft, setDraft] = useState<Profile>(me);
  const [org, setOrg] = useState<OrgMember | undefined>(member);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);

  const profileChange: ProfileChange = {};
  if (draft.display_name.trim() !== me.display_name) profileChange.displayName = draft.display_name.trim();
  if (!same(draft.avatar, me.avatar)) profileChange.avatar = draft.avatar ?? null;
  if (draft.banner_color !== me.banner_color) profileChange.bannerColor = draft.banner_color;
  if (!same(draft.banner_image, me.banner_image)) profileChange.bannerImage = draft.banner_image ?? null;
  if (!same(draft.theme, me.theme)) profileChange.theme = (draft.theme as [string, string] | null) ?? null;
  if (!same(draft.pronouns?.trim() || null, me.pronouns)) profileChange.pronouns = draft.pronouns?.trim() || null;
  if (!same(draft.about?.trim() || null, me.about)) profileChange.about = draft.about?.trim() || null;
  if (!same(draft.custom_status, me.custom_status)) profileChange.customStatus = draft.custom_status ?? null;
  const orgChange: OrgProfileChange = {};
  if (org && member) {
    if (org.name.trim() && org.name.trim() !== member.name) orgChange.name = org.name.trim();
    if (!same(org.pronouns?.trim() || null, member.pronouns)) orgChange.pronouns = org.pronouns?.trim() || null;
    if (!same(org.about?.trim() || null, member.about)) orgChange.about = org.about?.trim() || null;
    if (!same(org.avatar, member.avatar)) orgChange.avatar = org.avatar ?? null;
  }
  const dirty = Object.keys(profileChange).length + Object.keys(orgChange).length > 0;
  const valid = draft.display_name.trim() !== "" && (org === undefined || org.name.trim() !== "");

  const leave = () => {
    if (busy) return;
    if (dirty) setNudge((count) => count + 1);
    else onClose();
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") leave();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const save = async () => {
    if (!dirty || !valid || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSave(profileChange, orgChange);
      onClose();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };

  const picked = (file: File, width: number, height: number, limit: number, use: (data: string) => void) => void crop(file, width, height, limit).then(use, (error: unknown) => setProblem(reason(error)));
  const set = (change: Partial<Profile>) => setDraft((now) => ({ ...now, ...change }));
  const setMember = (change: Partial<OrgMember>) => setOrg((now) => (now ? { ...now, ...change } : now));
  const status = draft.custom_status;
  const setStatus = (change: Partial<CustomStatus>) => {
    const next = { text: status?.text ?? null, emoji: status?.emoji ?? null, expires_at: null, ...change };
    set({ custom_status: next.text?.trim() || next.emoji?.trim() ? next : null });
  };
  const shown = tab === "org" ? asShown(draft, org) : draft;
  const visible = { ...shown!, presence: me.presence === "invisible" ? ("offline" as const) : me.presence };

  return (
    <div className="overlay fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm sm:p-8" onMouseDown={(event) => event.target === event.currentTarget && leave()}>
      <div role="dialog" aria-modal="true" aria-label={t("Edit profile")} className="relative flex h-full max-h-[54rem] w-full max-w-6xl overflow-hidden rounded-2xl border bg-background shadow-2xl">
        <aside className="flex w-[24rem] shrink-0 flex-col border-e">
          <div className="border-b px-5 pt-5 pb-3">
            <h2 className="text-lg font-semibold">{t("Profiles")}</h2>
            {org ? (
              <div role="tablist" className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                {(["main", "org"] as const).map((value) => (
                  <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)} className={cn("truncate rounded-md px-2 py-1.5 text-xs font-medium transition-colors", tab === value ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                    {value === "main" ? t("Main profile") : t("In {organization}", { organization: organization ?? "" })}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-24">
            {tab === "main" ? (
              <>
                <Section title={t("Display name")}>
                  <Input maxLength={80} value={draft.display_name} onChange={(event) => set({ display_name: event.target.value })} />
                </Section>
                <Section title={t("Pronouns")}>
                  <Input maxLength={40} value={draft.pronouns ?? ""} placeholder={t("they/them")} onChange={(event) => set({ pronouns: event.target.value })} />
                </Section>
                <Section title={t("Avatar")}>
                  <PictureTile label={t("Change avatar")} round picture={<PersonAvatar profile={draft} account={me.account_id} size={80} />} onPick={(file) => picked(file, 256, 256, 190_000, (avatar) => set({ avatar }))} onClear={draft.avatar ? () => set({ avatar: null }) : null} />
                </Section>
                <Section title={t("Banner")} hint={t("A colour, or a picture over it.")}>
                  <div className="flex flex-wrap items-center gap-2">
                    {BANNERS.map((color) => (
                      <button key={color} type="button" aria-label={color} aria-pressed={draft.banner_color === color} onClick={() => set({ banner_color: color })} className={cn("size-8 rounded-lg outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring", draft.banner_color === color && "ring-2 ring-foreground")} style={{ background: color }} />
                    ))}
                    <label className="relative size-8 cursor-pointer overflow-hidden rounded-lg border border-dashed" title={t("Any colour")}>
                      <input type="color" value={draft.banner_color} onChange={(event) => set({ banner_color: event.target.value })} className="absolute inset-0 size-full cursor-pointer opacity-0" />
                      <span className="flex size-full items-center justify-center text-muted-foreground">+</span>
                    </label>
                  </div>
                  <PictureTile
                    label={t("Banner picture")}
                    picture={draft.banner_image ? <img src={draft.banner_image} alt="" className="size-full object-cover" /> : <span className="size-full" style={{ background: draft.banner_color }} />}
                    onPick={(file) => picked(file, 960, 384, 390_000, (banner_image) => set({ banner_image }))}
                    onClear={draft.banner_image ? () => set({ banner_image: null }) : null}
                  />
                </Section>
                <Section title={t("Profile theme")} hint={t("Two colours the card is painted with.")}>
                  <div className="grid grid-cols-5 gap-2">
                    <button type="button" aria-pressed={draft.theme == null} onClick={() => set({ theme: null })} className={cn("flex aspect-square items-center justify-center rounded-lg border text-2xs text-muted-foreground", draft.theme == null && "ring-2 ring-foreground ring-offset-2 ring-offset-background")}>
                      {t("None")}
                    </button>
                    {THEMES.map((pair) => (
                      <button key={pair.join()} type="button" aria-label={pair.join(" → ")} aria-pressed={same(draft.theme, pair)} onClick={() => set({ theme: pair })} className={cn("aspect-square rounded-lg", same(draft.theme, pair) && "ring-2 ring-foreground ring-offset-2 ring-offset-background")} style={{ background: `linear-gradient(180deg, ${pair[0]}, ${pair[1]})` }} />
                    ))}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    {[0, 1].map((index) => (
                      <label key={index} className="flex items-center gap-2">
                        <span className="relative size-8 overflow-hidden rounded-lg border" style={{ background: draft.theme?.[index] ?? "transparent" }}>
                          <input type="color" value={draft.theme?.[index] ?? (index === 0 ? "#2a1650" : "#743ed8")} onChange={(event) => set({ theme: index === 0 ? [event.target.value, draft.theme?.[1] ?? "#743ed8"] : [draft.theme?.[0] ?? "#2a1650", event.target.value] })} className="absolute inset-0 size-full cursor-pointer opacity-0" />
                        </span>
                        {index === 0 ? t("Top") : t("Bottom")}
                      </label>
                    ))}
                  </div>
                </Section>
                <Section title={t("About me")}>
                  <Textarea rows={4} maxLength={ABOUT_MAX} value={draft.about ?? ""} placeholder={t("A few words about you")} onChange={(event) => set({ about: event.target.value })} />
                  <span className="self-end text-2xs tabular-nums text-muted-foreground">{ABOUT_MAX - (draft.about ?? "").length}</span>
                </Section>
                <Section title={t("Custom status")}>
                  <div className="flex gap-2">
                    <Input className="w-14 text-center" maxLength={8} value={status?.emoji ?? ""} placeholder="🙂" aria-label={t("Status emoji")} onChange={(event) => setStatus({ emoji: event.target.value })} />
                    <Input className="flex-1" maxLength={128} value={status?.text ?? ""} placeholder={t("What are you up to?")} onChange={(event) => setStatus({ text: event.target.value })} />
                    {status ? (
                      <Button type="button" size="icon" variant="ghost" aria-label={t("Clear status")} onClick={() => set({ custom_status: null })}>
                        <XIcon />
                      </Button>
                    ) : null}
                  </div>
                </Section>
              </>
            ) : org ? (
              <>
                <p className="mx-5 mt-4 flex gap-2 rounded-xl border border-primary/40 bg-primary/8 px-3 py-2.5 text-xs">
                  <InfoIcon className="mt-px size-4 shrink-0 text-primary" />
                  {t("What you set here shows only in {organization}. Leave a field empty to show your main profile.", { organization: organization ?? "" })}
                </p>
                <Section title={t("Nickname")}>
                  <Input maxLength={80} value={org.name} onChange={(event) => setMember({ name: event.target.value })} />
                </Section>
                <Section title={t("Pronouns")}>
                  <Input maxLength={40} value={org.pronouns ?? ""} placeholder={draft.pronouns || t("they/them")} onChange={(event) => setMember({ pronouns: event.target.value })} />
                </Section>
                <Section title={t("Avatar in this organization")}>
                  <PictureTile label={t("Change avatar")} round picture={<PersonAvatar profile={asShown(draft, org)} account={me.account_id} name={org.name} size={80} />} onPick={(file) => picked(file, 256, 256, 190_000, (avatar) => setMember({ avatar }))} onClear={org.avatar ? () => setMember({ avatar: null }) : null} />
                </Section>
                <Section title={t("About me in this organization")}>
                  <Textarea rows={4} maxLength={ABOUT_MAX} value={org.about ?? ""} placeholder={draft.about || t("Tell this organization about yourself")} onChange={(event) => setMember({ about: event.target.value })} />
                  <span className="self-end text-2xs tabular-nums text-muted-foreground">{ABOUT_MAX - (org.about ?? "").length}</span>
                </Section>
              </>
            ) : null}
          </div>
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-4 overflow-hidden">
          <div aria-hidden className="absolute inset-0 scale-125 bg-cover bg-center opacity-50 blur-3xl saturate-150" style={{ backgroundColor: draft.theme?.[1] ?? draft.banner_color, backgroundImage: draft.banner_image ? `url("${draft.banner_image}")` : draft.theme ? `linear-gradient(160deg, ${draft.theme[0]}, ${draft.theme[1]})` : undefined }} />
          <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-background/20 to-background/70" />
          <p className="relative text-xs font-medium text-muted-foreground">{tab === "org" ? t("How {organization} sees you", { organization: organization ?? "" }) : t("How everyone sees you")}</p>
          <div className="relative">
            <ProfileCard profile={visible} member={tab === "org" ? org : member ? { ...member, name: member.name } : undefined} account={me.account_id} mine={false} large />
          </div>
        </div>

        <Button type="button" size="icon" variant="ghost" className="absolute end-3 top-3" aria-label={t("Close")} onClick={leave}>
          <XIcon />
        </Button>

        <div aria-live="polite" className={cn("pointer-events-none absolute inset-x-0 bottom-5 flex justify-center px-4 transition-all duration-300", dirty || problem ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0")}>
          <div key={nudge} className={cn("pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-xl border bg-popover px-4 py-2.5 shadow-xl", nudge > 0 && "animate-[shake_0.35s_ease-in-out] border-destructive/60")}>
            <span className={cn("min-w-0 flex-1 text-sm", problem ? "text-destructive-foreground" : nudge > 0 ? "font-medium" : "")}>{problem ?? (nudge > 0 ? t("Save or reset your changes first.") : t("You have unsaved changes."))}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(me);
                setOrg(member);
                setProblem(null);
                setNudge(0);
              }}
            >
              {t("Reset")}
            </Button>
            <Button type="button" size="sm" disabled={busy || !dirty || !valid} onClick={() => void save()}>
              {busy ? <Spinner size="sm" /> : null}
              {t("Save changes")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
