// Editing one's profile: the picture, the banner's colour, the names, the about and the status, with
// the card as colleagues will see it beside the form (ADR 0026).
import { ImagePlusIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";
import type { CustomStatus, OrgMember, Profile, ProfileChange } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { ProfileCard } from "./people";

const BANNERS = ["#743ed8", "#5865f2", "#2f9e6e", "#d9822b", "#d6409f", "#c2410c", "#0e7490", "#27272a"];
const ABOUT_MAX = 190;
const PICTURE = 256;

/** The picture cut to a centred square of 256 px, small enough for the hub to keep. */
async function square(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = PICTURE;
    canvas.height = PICTURE;
    canvas.getContext("2d")!.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, PICTURE, PICTURE);
    for (const quality of [0.86, 0.7, 0.5]) {
      const data = canvas.toDataURL("image/webp", quality);
      const fits = data.startsWith("data:image/webp") ? data : canvas.toDataURL("image/jpeg", quality);
      if (fits.length < 190_000) return fits;
    }
    throw new Error(t("That picture is too detailed to keep. Try a simpler one."));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ProfileDialog({ me, member, onSave, onClose }: {
  me: Profile;
  member: OrgMember | undefined;
  onSave: (change: ProfileChange, nickname: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [display, setDisplay] = useState(me.display_name);
  const [nick, setNick] = useState(member?.name ?? "");
  const [pronouns, setPronouns] = useState(me.pronouns ?? "");
  const [about, setAbout] = useState(me.about ?? "");
  const [banner, setBanner] = useState(me.banner_color);
  const [avatar, setAvatar] = useState<string | null>(me.avatar ?? null);
  const [statusText, setStatusText] = useState(me.custom_status?.text ?? "");
  const [statusEmoji, setStatusEmoji] = useState(me.custom_status?.emoji ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const status: CustomStatus | null = statusText.trim() || statusEmoji.trim() ? { text: statusText.trim() || null, emoji: statusEmoji.trim() || null, expires_at: null } : null;
  const preview: Profile = { ...me, display_name: display.trim() || me.display_name, pronouns: pronouns.trim() || null, about: about.trim() || null, banner_color: banner, avatar, custom_status: status };
  const previewMember = member ? { ...member, name: nick.trim() || member.name } : undefined;

  const save = async () => {
    if (busy || display.trim() === "") return;
    const change: ProfileChange = {};
    if (display.trim() !== me.display_name) change.displayName = display.trim();
    if (avatar !== (me.avatar ?? null)) change.avatar = avatar;
    if (banner !== me.banner_color) change.bannerColor = banner;
    if ((pronouns.trim() || null) !== (me.pronouns ?? null)) change.pronouns = pronouns.trim() || null;
    if ((about.trim() || null) !== (me.about ?? null)) change.about = about.trim() || null;
    if (JSON.stringify(status) !== JSON.stringify(me.custom_status ? { text: me.custom_status.text ?? null, emoji: me.custom_status.emoji ?? null, expires_at: null } : null)) change.customStatus = status;
    const nickname = member && nick.trim() !== "" && nick.trim() !== member.name ? nick.trim() : null;
    setBusy(true);
    setProblem(null);
    try {
      await onSave(change, nickname);
      onClose();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("Edit profile")}</DialogTitle>
          <DialogDescription>{t("Your profile is the same in every organization; the nickname is for this one.")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogPanel className="grid gap-6 sm:grid-cols-[1fr_auto]">
            <div className="flex min-w-0 flex-col gap-4">
              <label className="flex flex-col gap-1.5 text-xs font-medium">
                {t("Display name")}
                <Input autoFocus maxLength={80} value={display} onChange={(event) => setDisplay(event.target.value)} />
              </label>
              {member ? (
                <label className="flex flex-col gap-1.5 text-xs font-medium">
                  {t("Nickname in this organization")}
                  <Input maxLength={80} value={nick} onChange={(event) => setNick(event.target.value)} />
                </label>
              ) : null}
              <label className="flex flex-col gap-1.5 text-xs font-medium">
                {t("Pronouns")}
                <Input maxLength={40} value={pronouns} placeholder={t("they/them")} onChange={(event) => setPronouns(event.target.value)} />
              </label>
              <div className="flex flex-col gap-1.5 text-xs font-medium">
                {t("Avatar")}
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="secondary" onClick={() => picker.current?.click()}>
                    <ImagePlusIcon /> {t("Upload a picture")}
                  </Button>
                  {avatar ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => setAvatar(null)}>
                      <Trash2Icon /> {t("Remove")}
                    </Button>
                  ) : null}
                </div>
                <input
                  ref={picker}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void square(file).then(setAvatar, (error: unknown) => setProblem(reason(error)));
                  }}
                />
              </div>
              <div className="flex flex-col gap-1.5 text-xs font-medium">
                {t("Banner colour")}
                <div className="flex flex-wrap items-center gap-2">
                  {BANNERS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      aria-pressed={banner === color}
                      onClick={() => setBanner(color)}
                      className={cn("size-7 rounded-md outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring", banner === color && "ring-2 ring-foreground")}
                      style={{ background: color }}
                    />
                  ))}
                  <label className="relative size-7 cursor-pointer overflow-hidden rounded-md border border-dashed" title={t("Any colour")}>
                    <input type="color" value={banner} onChange={(event) => setBanner(event.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" />
                    <span className="flex size-full items-center justify-center text-muted-foreground">+</span>
                  </label>
                </div>
              </div>
              <label className="flex flex-col gap-1.5 text-xs font-medium">
                <span className="flex">
                  <span className="flex-1">{t("About me")}</span>
                  <span className="tabular-nums text-muted-foreground">{ABOUT_MAX - about.length}</span>
                </span>
                <Textarea rows={3} maxLength={ABOUT_MAX} value={about} onChange={(event) => setAbout(event.target.value)} />
              </label>
              <div className="flex flex-col gap-1.5 text-xs font-medium">
                {t("Custom status")}
                <div className="flex gap-2">
                  <Input className="w-14 text-center" maxLength={8} value={statusEmoji} placeholder="🙂" aria-label={t("Status emoji")} onChange={(event) => setStatusEmoji(event.target.value)} />
                  <Input className="flex-1" maxLength={128} value={statusText} placeholder={t("What are you up to?")} onChange={(event) => setStatusText(event.target.value)} />
                </div>
              </div>
              {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
            </div>
            <div className="hidden sm:block">
              <p className="mb-2 text-xs font-medium text-muted-foreground">{t("Preview")}</p>
              <ProfileCard profile={{ ...preview, presence: me.presence === "invisible" ? "offline" : me.presence }} member={previewMember} account={me.account_id} mine={false} />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={busy || display.trim() === ""}>
              {busy ? <Spinner size="sm" /> : null}
              {t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
