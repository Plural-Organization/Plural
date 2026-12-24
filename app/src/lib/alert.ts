import { t } from "~/i18n";

let context: AudioContext | null = null;
let restoreTitle: (() => void) | null = null;

function audio(): AudioContext {
  if (context === null || context.state === "closed") {
    context = new AudioContext();
  }
  return context;
}

/** Called synchronously from the join gesture so browsers allow later audio. */
export function unlockAudio(): void {
  try {
    void audio().resume().catch(() => undefined);
  } catch {
    return;
  }
}

/** Plays once the context runs: a browser may hold it until the page had a gesture. */
function withAudio(play: (sound: AudioContext) => void): void {
  try {
    const sound = audio();
    if (sound.state !== "running") {
      void sound.resume().then(() => {
        if (sound.state === "running") play(sound);
      }).catch(() => undefined);
      return;
    }
    play(sound);
  } catch {
    return;
  }
}

export function beep(): void {
  withAudio(play);
}

function play(sound: AudioContext): void {
  try {
    const oscillator = sound.createOscillator();
    const gain = sound.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, sound.currentTime);
    oscillator.frequency.setValueAtTime(1175, sound.currentTime + 0.09);
    gain.gain.setValueAtTime(0.0001, sound.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.18, sound.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, sound.currentTime + 0.22);
    oscillator.connect(gain).connect(sound.destination);
    oscillator.start();
    oscillator.stop(sound.currentTime + 0.24);
  } catch {
    return;
  }
}

export type Chime = "attention" | "done";

/** Notes of each chime, Hz and start in seconds: a rising pair asks, a falling third settles. */
const CHIMES: Record<Chime, { frequency: number; at: number }[]> = {
  attention: [
    { frequency: 659.25, at: 0 },
    { frequency: 987.77, at: 0.11 },
  ],
  done: [
    { frequency: 1046.5, at: 0 },
    { frequency: 783.99, at: 0.09 },
    { frequency: 523.25, at: 0.18 },
  ],
};

/** A short, quiet chime of the app's own: soft sine notes with a bell-like fade. */
export function chime(kind: Chime): void {
  withAudio((sound) => {
    try {
      const out = sound.createGain();
      out.gain.value = 0.07;
      out.connect(sound.destination);
      for (const note of CHIMES[kind]) {
        const start = sound.currentTime + note.at;
        const oscillator = sound.createOscillator();
        const gain = sound.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(note.frequency, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(1, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
        oscillator.connect(gain).connect(out);
        oscillator.start(start);
        oscillator.stop(start + 0.52);
      }
    } catch {
      return;
    }
  });
}

export function flagTitle(text: string): void {
  if (!document.hidden) {
    return;
  }
  restoreTitle?.();
  const original = document.title;
  document.title = `✉ ${text}`;
  const restore = (): void => {
    document.title = original;
    window.removeEventListener("focus", restore);
    document.removeEventListener("visibilitychange", onVisible);
    restoreTitle = null;
  };
  const onVisible = (): void => {
    if (!document.hidden) {
      restore();
    }
  };
  window.addEventListener("focus", restore);
  document.addEventListener("visibilitychange", onVisible);
  restoreTitle = restore;
}

export function alertNotice(text: string): void {
  beep();
  flagTitle(text);
}

export const mentionText = (name: string, direct: boolean): string => (direct ? t("{name} wrote to you", { name }) : t("{name} mentioned you", { name }));

export function alertMention(who: string, direct: boolean): void {
  alertNotice(mentionText(who, direct));
}
