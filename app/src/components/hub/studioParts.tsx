// What the profile and the organization editors share: their banner colours and the pieces of their forms.
import { ImagePlusIcon, Trash2Icon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

export const BANNERS = ["#743ed8", "#5b6ee1", "#2f9e6e", "#d9822b", "#d6409f", "#c2410c", "#0e7490", "#27272a"];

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
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100 pointer-coarse:opacity-60">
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
