// Pick how you look: one of Plural's orbs, or a photo of your own, cropped square and kept here.
import { CameraIcon, CheckIcon } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { setLook, useLook } from "~/state/profile";
import { ORBS, orbStyle } from "../chat/Timeline";
import { MyAvatar } from "../MyAvatar";
import { Button } from "../ui/button";
import { Outcome, Row, Section } from "./SettingsKit";

function squarePhoto(file: File, size = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const side = Math.min(image.width, image.height);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      canvas.getContext("2d")?.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.9));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file is not a picture."));
    };
    image.src = url;
  });
}

export function AvatarPicker({ seed }: { seed: string }) {
  const look = useLook();
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const orbs = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = look.kind === "orb" ? look.index : -1;
  // Arrow keys move between orbs, as in any radio group; Tab enters at the chosen one.
  const onKey = (event: React.KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = (index + step + ORBS.length) % ORBS.length;
    setLook({ kind: "orb", index: next });
    orbs.current[next]?.focus();
  };
  return (
    <Section title="Avatar">
      <Row
        media={<MyAvatar seed={seed} className="size-12" />}
        title="How others see you"
        note={look.kind === "photo" ? "Your photo, cropped square and kept on this computer." : look.kind === "orb" ? "An orb you picked." : "The orb your name gives you. Pick another, or use a photo."}
        footer={
          <div className="flex flex-col gap-3">
            <div role="radiogroup" aria-label={t("Avatar")} className="flex flex-wrap gap-2">
              {ORBS.map((_, index) => {
                const selected = chosen === index;
                return (
                  <button
                    key={index}
                    ref={(node) => {
                      orbs.current[index] = node;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected || (chosen === -1 && index === 0) ? 0 : -1}
                    aria-label={t("Orb {n}", { n: index + 1 })}
                    title={t("Orb {n}", { n: index + 1 })}
                    onKeyDown={(event) => onKey(event, index)}
                    onClick={() => setLook({ kind: "orb", index })}
                    className={cn(
                      "flex size-8 items-center justify-center rounded-full shadow-[inset_0_1px_1px_rgb(255_255_255/45%),0_2px_6px_-2px_rgb(0_0_0/50%)] outline-none transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                      selected && "ring-2 ring-foreground/80 ring-offset-2 ring-offset-card",
                    )}
                    style={orbStyle(index)}
                  >
                    {selected ? <CheckIcon className="size-3.5 text-white drop-shadow" /> : null}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => file.current?.click()}>
                <CameraIcon /> {look.kind === "photo" ? t("Choose another photo") : t("Use a photo")}
              </Button>
              {look.kind !== "auto" ? (
                <Button size="sm" variant="ghost-muted" onClick={() => setLook({ kind: "auto" })}>
                  {t("Use the orb my name gives")}
                </Button>
              ) : null}
            </div>
            {problem ? <Outcome tone="danger">{problem}</Outcome> : null}
          </div>
        }
      />
      <input
        ref={file}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (event) => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          if (!picked) return;
          setProblem(null);
          try {
            setLook({ kind: "photo", data: await squarePhoto(picked) });
          } catch (error) {
            setProblem(t(error instanceof Error ? error.message : String(error)));
          }
        }}
      />
    </Section>
  );
}
