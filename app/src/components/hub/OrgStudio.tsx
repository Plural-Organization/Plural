// The organization's settings, the way Slack and Discord show theirs: what it is called, what it
// is about, its logo and banner, with a live preview of how members see it; deleting it last.
import { HashIcon, Trash2Icon, UsersIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { OrgMember, Organization } from "@plural/client";
import { t } from "~/i18n";
import { logoPicture } from "~/lib/picture";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { ConfirmDelete } from "../ConfirmDelete";
import { OrgFace } from "../OrgRail";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { OrgBanner } from "./OrgBanner";
import { BANNERS, crop, PictureTile, Section } from "./studioParts";
import { PersonAvatar } from "./people";

const ABOUT_MAX = 300;

type Look = Pick<Organization, "name" | "logo" | "description" | "banner_color" | "banner_image">;

const lookOf = (organization: Organization): Look => ({
  name: organization.name,
  logo: organization.logo ?? null,
  description: organization.description ?? null,
  banner_color: organization.banner_color,
  banner_image: organization.banner_image ?? null,
});

/** What a member sees of the organization: banner, logo, name, what it is about. */
function OrgCard({ look, members, channels }: { look: Look; members: OrgMember[]; channels: string[] }) {
  return (
    <div className="w-[22rem] overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-2xl">
      <OrgBanner look={look} className="h-28" />
      <div className="relative px-5 pb-5">
        <span className="-mt-9 flex size-[4.5rem] items-center justify-center overflow-hidden rounded-2xl border-4 border-popover text-xl font-semibold text-white" style={{ background: look.banner_color }}>
          <OrgFace name={look.name || "?"} logo={look.logo} />
        </span>
        <h3 className="mt-2 truncate text-lg font-semibold">{look.name || t("Name")}</h3>
        <p className="mt-0.5 flex items-center gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <UsersIcon className="size-3.5" /> {t("{count} members", { count: String(members.length) })}
          </span>
          <span className="flex items-center gap-1">
            <HashIcon className="size-3.5" /> {t("{count} channels", { count: String(channels.length) })}
          </span>
        </p>
        {look.description ? <p className="mt-3 text-sm whitespace-pre-wrap">{look.description}</p> : <p className="mt-3 text-sm text-muted-foreground italic">{t("No description yet")}</p>}
        {members.length > 0 ? (
          <div className="mt-4 flex -space-x-2">
            {members.slice(0, 7).map((member) => (
              <span key={member.account_id} className="rounded-full ring-2 ring-popover">
                <PersonAvatar profile={undefined} account={member.account_id} name={member.name} size={28} />
              </span>
            ))}
            {members.length > 7 ? <span className="flex size-7 items-center justify-center rounded-full bg-muted text-2xs font-medium ring-2 ring-popover">+{members.length - 7}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The top of the left column as it will look with these settings. */
function SidebarPreview({ look, channels }: { look: Look; channels: string[] }) {
  return (
    <div className="w-56 overflow-hidden rounded-xl border bg-sidebar text-sidebar-foreground shadow-xl">
      <div className="relative h-16">
        <OrgBanner look={look} className="absolute inset-0" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/10 to-black/55" />
        <p className="absolute inset-x-3 bottom-2 truncate text-sm font-semibold text-white drop-shadow">{look.name || t("Name")}</p>
      </div>
      <div className="flex flex-col gap-1 p-2 text-xs text-sidebar-muted-foreground">
        {(channels.length > 0 ? channels.slice(0, 4) : ["general"]).map((channel) => (
          <span key={channel} className="flex items-center gap-1.5 px-1.5 py-0.5">
            <HashIcon className="size-3.5" /> {channel}
          </span>
        ))}
      </div>
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function OrgStudio({ organization, owner, members, channels, onSaved, onDeleted, onClose, embedded = false }: {
  organization: Organization;
  owner: boolean;
  members: OrgMember[];
  channels: string[];
  onSaved: () => void;
  onDeleted: () => void;
  onClose: () => void;
  /** A section of the organization's settings window, not a window of its own. */
  embedded?: boolean;
}) {
  const [draft, setDraft] = useState<Look>(() => lookOf(organization));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);
  const [removing, setRemoving] = useState(false);
  const saved = lookOf(organization);
  const set = (change: Partial<Look>) => setDraft((now) => ({ ...now, ...change }));

  const change: Parameters<ReturnType<typeof hub>["updateOrganization"]>[1] = {};
  if (draft.name.trim() !== saved.name) change.name = draft.name.trim();
  if (!same(draft.logo, saved.logo)) change.logo = draft.logo ?? null;
  if (!same(draft.description?.trim() || null, saved.description)) change.description = draft.description?.trim() || null;
  if (draft.banner_color !== saved.banner_color) change.banner_color = draft.banner_color;
  if (!same(draft.banner_image, saved.banner_image)) change.banner_image = draft.banner_image ?? null;
  const dirty = Object.keys(change).length > 0;
  const valid = draft.name.trim() !== "";

  const leave = () => {
    if (busy || removing) return;
    if (dirty) setNudge((count) => count + 1);
    else onClose();
  };
  useEffect(() => {
    if (embedded) return;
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
      // The hub keeps a picture as a link of its own, not the `data:` URL sent: start over from what it kept.
      const kept = await hub().updateOrganization(organization.id, change);
      setDraft(lookOf(kept.organization));
      onSaved();
      if (!embedded) onClose();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  const failed = (error: unknown) => setProblem(t(reason(error)));

  const body = (
      <>
        <aside className={cn("flex shrink-0 flex-col border-e phone:w-full phone:border-e-0", embedded ? "w-[22rem]" : "w-[24rem]")}>
          <div className="border-b px-5 pt-5 pb-4">
            <h2 className="text-lg font-semibold">{embedded ? t("Profile") : t("Organization settings")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("Everyone in {organization} sees these.", { organization: organization.name })}</p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-24">
            <Section title={t("Name")}>
              <Input maxLength={80} value={draft.name} onChange={(event) => set({ name: event.target.value })} />
            </Section>
            <Section title={t("Description")} hint={t("What the organization is about. Members and people you invite see it.")}>
              <Textarea rows={4} maxLength={ABOUT_MAX} value={draft.description ?? ""} placeholder={t("We build…")} onChange={(event) => set({ description: event.target.value })} />
              <span className="self-end text-2xs tabular-nums text-muted-foreground">{ABOUT_MAX - (draft.description ?? "").length}</span>
            </Section>
            <Section title={t("Logo")} hint={t("Square, shown in the list of organizations.")}>
              <PictureTile
                label={t("Upload logo")}
                picture={
                  <span className="flex size-full items-center justify-center text-xl font-semibold text-white" style={{ background: draft.banner_color }}>
                    <OrgFace name={draft.name || "?"} logo={draft.logo} />
                  </span>
                }
                square
                onPick={(file) => void logoPicture(file).then((logo) => set({ logo }), failed)}
                onClear={draft.logo ? () => set({ logo: null }) : null}
              />
            </Section>
            <Section title={t("Banner")} hint={t("A colour, or a picture over it. It sits behind the name at the top of the sidebar.")}>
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
                picture={<OrgBanner look={draft} className="size-full" />}
                onPick={(file) => void crop(file, 960, 384, 390_000).then((banner_image) => set({ banner_image }), failed)}
                onClear={draft.banner_image ? () => set({ banner_image: null }) : null}
              />
            </Section>
            {owner ? (
              <Section title={t("Danger zone")}>
                <p className="-mt-1 text-xs text-muted-foreground">{t("Deleting the organization takes its channels, chat, topics, pages and invites with it.")}</p>
                <Button type="button" size="sm" variant="destructive-outline" className="self-start" onClick={() => setRemoving(true)}>
                  <Trash2Icon /> {t("Delete organization")}
                </Button>
              </Section>
            ) : null}
          </div>
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-6 overflow-hidden p-6 phone:hidden">
          <OrgBanner look={draft} className="absolute inset-0 scale-125 opacity-45 blur-3xl saturate-150" />
          <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-background/20 to-background/75" />
          <p className="relative text-xs font-medium text-muted-foreground">{t("How members see it")}</p>
          <div className="relative flex flex-wrap items-start justify-center gap-6">
            <OrgCard look={draft} members={members} channels={channels} />
            <SidebarPreview look={draft} channels={channels} />
          </div>
        </div>

        {embedded ? null : (
          <Button type="button" size="icon" variant="ghost" className="absolute end-3 top-3" aria-label={t("Close")} onClick={leave}>
            <XIcon />
          </Button>
        )}

        <div aria-live="polite" className={cn("pointer-events-none absolute inset-x-0 bottom-5 flex justify-center px-4 transition-all duration-300", dirty || problem ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0")}>
          <div key={nudge} className={cn("pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-xl border bg-popover px-4 py-2.5 shadow-xl", nudge > 0 && "animate-[shake_0.35s_ease-in-out] border-destructive/60")}>
            <span className={cn("min-w-0 flex-1 text-sm", problem ? "text-destructive-foreground" : nudge > 0 ? "font-medium" : "")}>{problem ?? (nudge > 0 ? t("Save or reset your changes first.") : t("You have unsaved changes."))}</span>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setDraft(saved); setProblem(null); setNudge(0); }}>
              {t("Reset")}
            </Button>
            <Button type="button" size="sm" disabled={busy || !dirty || !valid} onClick={() => void save()}>
              {busy ? <Spinner size="sm" /> : null}
              {t("Save changes")}
            </Button>
          </div>
        </div>
      </>
  );
  const confirm = (
      <ConfirmDelete
        open={removing}
        layer="z-[130]"
        title={t("Delete {organization}?", { organization: organization.name })}
        description={t("Its channels, chat, topics, pages, invites and shared sessions are deleted for everyone in it. The sessions themselves stay on the computers that run them. This cannot be undone.")}
        action={t("Delete organization")}
        typed={organization.name}
        onConfirm={async () => {
          await hub().deleteOrganization(organization.id);
          onDeleted();
        }}
        onClose={() => setRemoving(false)}
      />
  );
  if (embedded) {
    return (
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {body}
        {confirm}
      </div>
    );
  }
  return (
    <div className="overlay fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm sm:p-8 phone:p-0" onMouseDown={(event) => event.target === event.currentTarget && leave()}>
      <div role="dialog" aria-modal="true" aria-label={t("Organization settings")} className="relative flex h-full max-h-[54rem] w-full max-w-6xl overflow-hidden rounded-2xl border bg-background shadow-2xl phone:max-h-none phone:rounded-none phone:border-0">
        {body}
      </div>
      {confirm}
    </div>
  );
}
