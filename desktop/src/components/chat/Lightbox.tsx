// A message's pictures full size, over everything: Esc closes, the arrow keys step through the
// message's pictures, and the picture can be opened in the system viewer or saved.
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { isMacPlatform } from "~/lib/utils";
import { desktop } from "~/platform";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import type { FileRef } from "./MessageFiles";

export interface LightboxState {
  pictures: FileRef[];
  index: number;
}

async function bytesOf(url: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

export function Lightbox({ state, onIndex, onClose }: { state: LightboxState | null; onIndex: (index: number) => void; onClose: () => void }) {
  const [busy, setBusy] = useState<"open" | "save" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const pictures = state?.pictures ?? [];
  const index = state?.index ?? 0;
  const picture = pictures[index] ?? null;
  const many = pictures.length > 1;
  const step = (by: number) => {
    if (!many) return;
    setNote(null);
    onIndex((index + by + pictures.length) % pictures.length);
  };
  const act = async (kind: "open" | "save") => {
    if (picture?.url == null || busy !== null) return;
    setBusy(kind);
    setNote(null);
    try {
      const data = await bytesOf(picture.url);
      if (kind === "open") {
        const problem = await desktop().openImage(picture.name, data);
        if (problem) setNote(problem);
      } else {
        const saved = await desktop().saveImage(picture.name, data);
        if (saved !== null) setNote(t("Saved to {path}", { path: saved }));
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="items-center gap-3"
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            step(event.key === "ArrowRight" ? 1 : -1);
          }
        }}
      >
        <DialogTitle className="sr-only">{picture?.name ?? t("Picture")}</DialogTitle>
        <div className="relative flex min-h-0 items-center justify-center">
          {picture?.url ? <img key={picture.id} src={picture.url} alt={picture.name} className="block max-h-[calc(100vh-10rem)] max-w-[min(92vw,100%)] animate-step-in rounded-xl object-contain shadow-2xl" draggable={false} /> : null}
          {many ? (
            <>
              <Button variant="media-navigation" size="icon" className="absolute start-2 top-1/2 -translate-y-1/2" aria-label={t("Previous picture")} onClick={() => step(-1)}>
                <ChevronLeftIcon />
              </Button>
              <Button variant="media-navigation" size="icon" className="absolute end-2 top-1/2 -translate-y-1/2" aria-label={t("Next picture")} onClick={() => step(1)}>
                <ChevronRightIcon />
              </Button>
            </>
          ) : null}
        </div>
        <div className="flex max-w-[92vw] flex-wrap items-center justify-center gap-1.5 rounded-xl bg-black/60 px-2 py-1.5 text-white/85 backdrop-blur">
          <span className="max-w-64 truncate px-1.5 text-xs" title={picture?.name}>
            {picture?.name}
            {many ? <span className="ms-1.5 tabular-nums text-white/55">{t("{current} of {total}", { current: index + 1, total: pictures.length })}</span> : null}
          </span>
          <Button size="xs" variant="overlay" onClick={() => void act("open")} disabled={busy !== null}>
            {busy === "open" ? <Spinner size="xs" /> : <ExternalLinkIcon />}
            {isMacPlatform() ? t("Open in Preview") : t("Open")}
          </Button>
          <Button size="xs" variant="overlay" onClick={() => void act("save")} disabled={busy !== null}>
            {busy === "save" ? <Spinner size="xs" /> : <DownloadIcon />}
            {t("Save")}
          </Button>
          <Button size="icon-xs" variant="overlay" aria-label={t("Close")} onClick={onClose}>
            <XIcon />
          </Button>
        </div>
        {note ? (
          <p role="status" className="max-w-[92vw] truncate text-xs text-white/70">
            {note}
          </p>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
