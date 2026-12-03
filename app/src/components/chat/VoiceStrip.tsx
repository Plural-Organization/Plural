// What the mic is doing, inside the prompt box: a live level meter while it listens, a short
// wait while the words come back, and the way to set voice up when nothing can transcribe yet.
import { CheckIcon, MicIcon, MicOffIcon, XIcon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { Voice } from "~/session/useVoice";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Spinner } from "../ui/spinner";

function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function VoiceStrip({ voice, onOpenSettings }: { voice: Voice; onOpenSettings?: () => void }) {
  if (voice.phase === "idle") return null;
  if (voice.phase === "setup" || voice.phase === "error") {
    const setup = voice.phase === "setup";
    return (
      <div role="status" className="mx-3 mt-3 flex animate-step-in items-start gap-3 rounded-xl bg-foreground/[0.045] px-3 py-2.5 ring-1 ring-inset ring-foreground/8">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-background/60 text-muted-foreground">{setup ? <MicIcon className="size-3.5" /> : <MicOffIcon className="size-3.5" />}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs font-medium text-foreground">{setup ? t("Set up voice") : t("Voice did not work")}</span>
          <span className="max-w-[62ch] text-xs leading-relaxed text-pretty text-muted-foreground">
            {setup ? t("The mic needs a speech service to turn your voice into text. Save an OpenAI or Groq API key in Settings and Plural uses its Whisper model. The Mac app also understands speech on its own once it is installed.") : voice.message}
          </span>
          {setup && onOpenSettings ? (
            <div className="pt-1">
              <Button size="xs" variant="outline" onClick={onOpenSettings}>
                {t("Open settings")}
              </Button>
            </div>
          ) : null}
        </div>
        <button type="button" onClick={voice.dismiss} className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground" aria-label={t("Close")}>
          <XIcon className="size-3" />
        </button>
      </div>
    );
  }
  const listening = voice.phase === "recording";
  return (
    <div role="status" aria-live="polite" className="flex min-h-12 animate-step-in items-center gap-3 px-4 pt-3 pb-1.5">
      <span className="relative flex size-2.5 shrink-0" aria-hidden>
        {listening ? <span className="absolute inset-0 rounded-full bg-destructive/60 motion-safe:animate-ping" /> : null}
        <span className={cn("relative size-2.5 rounded-full", listening ? "bg-destructive" : "bg-muted-foreground/50")} />
      </span>
      <div className="flex h-7 min-w-0 flex-1 items-center gap-[3px]" aria-hidden>
        {voice.levels.map((level, index) => (
          <span
            key={index}
            className={cn("w-[3px] shrink-0 rounded-full transition-[height] duration-100 ease-out", listening ? "bg-foreground/70" : "bg-foreground/25")}
            style={{ height: `${Math.max(3, Math.round(level * 26))}px` }}
          />
        ))}
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">
        {voice.phase === "starting" ? t("Starting the mic…") : voice.phase === "transcribing" ? (
          <span className="inline-flex items-center gap-1.5">
            <Spinner size="xs" /> {t("Turning speech into text…")}
          </span>
        ) : (
          <>
            {t("Listening")} {clock(voice.elapsed)}
          </>
        )}
      </span>
      {voice.phase !== "transcribing" ? (
        <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:inline-flex">
          <Kbd>Esc</Kbd> {t("to cancel")}
        </span>
      ) : null}
      {listening ? (
        <div className="flex items-center gap-1">
          <Button size="icon-xs" variant="ghost-muted" onClick={voice.cancel} aria-label={t("Cancel recording")} title={t("Cancel recording (Esc)")}>
            <XIcon />
          </Button>
          <Button size="icon-xs" variant="default" className="rounded-full before:rounded-full" onClick={voice.stop} aria-label={t("Stop and transcribe")} title={t("Stop and transcribe")}>
            <CheckIcon />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
