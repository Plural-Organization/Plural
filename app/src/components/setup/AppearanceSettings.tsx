// Make the app yours: light or dark, an accent colour, and a wallpaper behind new sessions, one
// of Plural's scenes or a picture of your own, with the halftone screen and how dark it sits.
import { Slider } from "@heroui/react";
import { CheckIcon, ImagePlusIcon, MonitorIcon, MoonIcon, SunIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { WALLPAPERS } from "~/lib/wallpapers";
import { cn } from "~/lib/utils";
import { ACCENTS, setAppearance, shrinkPicture, useAppearance, type Mode } from "~/state/appearance";
import { t } from "~/i18n";
import { Row, Section, Toggle } from "./SettingsKit";
import { Backdrop, WallpaperThumb } from "../Backdrop";
import { Button } from "../ui/button";

/** A machined tray with a plate inside: the outer shell and the inner core of a choice. */
function Bezel({ selected, onClick, children, className, label }: { selected: boolean; onClick: () => void; children: ReactNode; className?: string; label: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-label={label}
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        "group relative rounded-[1.1rem] bg-foreground/[0.04] p-1 ring-1 ring-foreground/8 outline-none transition-[transform,box-shadow] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]",
        selected && "ring-2 ring-primary shadow-[0_8px_30px_-12px_var(--primary)]",
        className,
      )}
    >
      <span className="relative block overflow-hidden rounded-[calc(1.1rem-0.25rem)] shadow-[inset_0_1px_1px_rgb(255_255_255/12%)]">{children}</span>
      {selected ? (
        <span className="absolute end-2.5 top-2.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md">
          <CheckIcon className="size-3" />
        </span>
      ) : null}
    </button>
  );
}

const MODES: { id: Mode; label: string; icon: typeof SunIcon }[] = [
  { id: "system", label: "System", icon: MonitorIcon },
  { id: "dark", label: "Dark", icon: MoonIcon },
  { id: "light", label: "Light", icon: SunIcon },
];

export function AppearanceSettings() {
  const appearance = useAppearance();
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const upload = async (picked: File | undefined) => {
    if (!picked) return;
    setProblem(null);
    try {
      setAppearance({ custom: await shrinkPicture(picked), wallpaper: "custom" });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="hero flex flex-col gap-7">
      <div className="relative h-36 overflow-hidden rounded-xl ring-1 ring-foreground/10" aria-hidden>
        <Backdrop />
        <div className="relative flex h-full flex-col justify-end gap-2 p-4">
          <span className="w-fit rounded-md bg-foreground/10 px-2 py-0.5 text-2xs font-medium text-foreground/80 backdrop-blur-sm">{t("Preview")}</span>
          <p className="font-display text-xl font-bold">{t("What are we building today?")}</p>
          <div className="flex items-center gap-2">
            <span className="tactile rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">{t("Open a project")}</span>
            <span className="text-xs text-muted-foreground">{t("Your accent, your wallpaper")}</span>
          </div>
        </div>
      </div>

      <Section title="Mode" bare>
        <div role="radiogroup" aria-label={t("Mode")} className="grid grid-cols-3 gap-2">
          {MODES.map((mode) => (
            <Bezel key={mode.id} label={t(mode.label)} selected={appearance.mode === mode.id} onClick={() => setAppearance({ mode: mode.id })}>
              <span className={cn("flex h-14 flex-col items-center justify-center gap-1 text-xs font-medium", mode.id === "light" ? "bg-zinc-100 text-zinc-900" : mode.id === "dark" ? "bg-[oklch(0.155_0.004_286)] text-zinc-100" : "bg-[linear-gradient(115deg,#f4f4f5_50%,oklch(0.155_0.004_286)_50%)] text-zinc-500")}>
                <span className={cn("flex flex-col items-center gap-1.5 rounded-lg px-2.5 py-1", mode.id === "system" && "bg-zinc-800/85 text-zinc-100 backdrop-blur-sm")}>
                  <mode.icon className="size-4" />
                  {t(mode.label)}
                </span>
              </span>
            </Bezel>
          ))}
        </div>
      </Section>

      <Section title="Accent" note="Buttons, selections and links." bare>
        <div role="radiogroup" aria-label={t("Accent")} className="flex flex-wrap gap-2.5 px-1">
          {ACCENTS.map((accent) => (
            <button
              key={accent.id}
              type="button"
              title={t(accent.name)}
              role="radio"
              aria-label={t(accent.name)}
              aria-checked={appearance.accent === accent.id}
              onClick={() => setAppearance({ accent: accent.id })}
              className={cn(
                "flex size-8 items-center justify-center rounded-full ring-1 ring-foreground/10 outline-none transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-95",
                appearance.accent === accent.id && "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background",
              )}
              style={{ background: `linear-gradient(145deg, ${accent.dark}, ${accent.light})`, boxShadow: "inset 0 1px 1px rgb(255 255 255 / 35%), 0 2px 6px -2px rgb(0 0 0 / 50%)" }}
            >
              {appearance.accent === accent.id ? <CheckIcon className={cn("size-4", accent.id === "mono" ? "text-zinc-900" : "text-white")} /> : null}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Wallpaper" note="Behind new sessions. Original scenes, or a picture of your own." bare>
        <div role="radiogroup" aria-label={t("Wallpaper")} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 @3xl:grid-cols-4">
          <Bezel label={t("No wallpaper")} selected={appearance.wallpaper === "none"} onClick={() => setAppearance({ wallpaper: "none" })}>
            <span className="flex aspect-[16/10] items-center justify-center bg-background text-xs text-muted-foreground">
              <XIcon className="me-1 size-3.5" /> {t("None")}
            </span>
          </Bezel>
          {WALLPAPERS.map((wallpaper) => (
            <Bezel key={wallpaper.id} label={t(wallpaper.name)} selected={appearance.wallpaper === wallpaper.id} onClick={() => setAppearance({ wallpaper: wallpaper.id })}>
              <span className="block aspect-[16/10]">
                <WallpaperThumb id={wallpaper.id} />
              </span>
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2.5 pt-6 pb-1.5 text-start text-xs font-medium text-white">{t(wallpaper.name)}</span>
            </Bezel>
          ))}
          <Bezel
            label={t("Your own picture")}
            selected={appearance.wallpaper === "custom"}
            onClick={() => (appearance.custom && appearance.wallpaper !== "custom" ? setAppearance({ wallpaper: "custom" }) : file.current?.click())}
          >
            <span className="block aspect-[16/10]">
              {appearance.custom ? (
                <WallpaperThumb id="custom" custom={appearance.custom} />
              ) : (
                <span className="flex size-full flex-col items-center justify-center gap-1.5 bg-[repeating-linear-gradient(135deg,transparent_0_8px,color-mix(in_srgb,var(--foreground)_4%,transparent)_8px_16px)] text-xs text-muted-foreground">
                  <ImagePlusIcon className="size-5" /> {t("Your picture")}
                </span>
              )}
            </span>
            {appearance.custom ? <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2.5 pt-6 pb-1.5 text-start text-xs font-medium text-white">{t("Your picture")}</span> : null}
          </Bezel>
        </div>
        <input ref={file} type="file" accept="image/*" className="hidden" onChange={(event) => void upload(event.target.files?.[0])} />
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {appearance.custom ? (
            <>
              <Button size="xs" variant="outline" onClick={() => file.current?.click()}>
                {t("Choose another picture")}
              </Button>
              <Button size="xs" variant="ghost-muted" onClick={() => setAppearance({ custom: null, wallpaper: appearance.wallpaper === "custom" ? "nightfall" : appearance.wallpaper })}>
                {t("Remove your picture")}
              </Button>
            </>
          ) : null}
          {problem ? <span role="alert" className="text-destructive-foreground">{t(problem)}</span> : null}
        </div>
      </Section>

      {appearance.wallpaper !== "none" ? (
        <Section title="Wallpaper look">
          <Row title="Darken" note="How much the wallpaper fades behind text.">
            <Slider
              aria-label={t("Darken")}
              value={Math.round(appearance.dim * 100)}
              minValue={0}
              maxValue={90}
              step={1}
              onChange={(value) => setAppearance({ dim: (Array.isArray(value) ? value[0]! : value) / 100 })}
              className="flex w-48 items-center gap-3"
            >
              <Slider.Track className="flex-1">
                <Slider.Fill />
                <Slider.Thumb />
              </Slider.Track>
              <Slider.Output className="w-9 text-end text-xs text-muted-foreground tabular-nums" />
            </Slider>
          </Row>
          <Row title="Halftone screen" note="Prints the wallpaper as dots, like a newspaper.">
            <Toggle label="Halftone screen" on={appearance.halftone} onChange={(halftone) => setAppearance({ halftone })} />
          </Row>
          <Row title="Behind conversations" note="Keeps a quieter wallpaper behind open sessions too.">
            <Toggle label="Behind conversations" on={appearance.behindChats} onChange={(behindChats) => setAppearance({ behindChats })} />
          </Row>
        </Section>
      ) : null}
    </div>
  );
}
