// The composer's mic: record with MediaRecorder, show the level while it listens, and hand the
// recording to the main process, which turns it into text (electron/voice.ts).
import { useEffect, useRef, useState } from "react";
import { lang, t } from "~/i18n";
import { shell } from "~/platform";

export type VoicePhase = "idle" | "starting" | "recording" | "transcribing" | "setup" | "error";

const BARS = 40;
const MAX_MS = 120_000;
const RATE = 16_000;

export interface Voice {
  phase: VoicePhase;
  levels: number[];
  elapsed: number;
  message: string | null;
  via: "openai" | "groq" | "macos" | null;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  toggle: () => void;
  dismiss: () => void;
}

/** Mono 16 kHz 16-bit WAV, which Whisper and macOS speech both read. */
async function toWav(blob: Blob): Promise<Uint8Array> {
  const context = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await context.decodeAudioData(await blob.arrayBuffer());
  } finally {
    void context.close();
  }
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) => [...value].forEach((char, index) => out.setUint8(at + index, char.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true);
  out.setUint32(28, RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => out.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true));
  return new Uint8Array(out.buffer);
}

export function useVoice(onText: (text: string) => void): Voice {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
  const [elapsed, setElapsed] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [via, setVia] = useState<Voice["via"]>(null);
  const live = useRef<{ recorder: MediaRecorder; stream: MediaStream; context: AudioContext; frame: number; timer: ReturnType<typeof setTimeout>; started: number; keep: boolean; chunks: Blob[] } | null>(null);
  // The recording asked for last: one still starting stops there when this is no longer it.
  const wanted = useRef(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const deliver = useRef(onText);
  deliver.current = onText;

  const teardown = () => {
    const current = live.current;
    if (current === null) return;
    cancelAnimationFrame(current.frame);
    clearTimeout(current.timer);
    current.stream.getTracks().forEach((track) => track.stop());
    void current.context.close();
  };

  useEffect(() => () => {
    wanted.current++;
    if (live.current) live.current.keep = false;
    teardown();
    if (live.current?.recorder.state === "recording") live.current.recorder.stop();
    live.current = null;
  }, []);

  const finish = async (chunks: Blob[], type: string) => {
    setPhase("transcribing");
    try {
      const wav = await toWav(new Blob(chunks, { type }));
      const result = await shell().transcribe(wav, lang());
      if (result.ok) {
        if (result.text !== "") deliver.current(result.text);
        setPhase("idle");
        if (result.text === "") {
          setMessage(t("Did not catch any words. Try again a little closer to the mic."));
          setPhase("error");
        }
      } else if (result.problem === "setup") {
        setMessage(null);
        setPhase("setup");
      } else {
        setMessage(result.problem === "permission" ? t("Speech recognition is off for Plural. Turn it on in System Settings, Privacy and security.") : result.problem === "language" ? t("This Mac cannot recognise speech in the app language yet.") : result.message);
        setPhase("error");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setPhase("error");
    }
  };

  const start = () => {
    if (phaseRef.current === "recording" || phaseRef.current === "starting" || phaseRef.current === "transcribing") return;
    setPhase("starting");
    setMessage(null);
    const mine = ++wanted.current;
    void (async () => {
      const status = await shell().voice().catch(() => ({ ready: false, via: null }));
      if (wanted.current !== mine) return;
      setVia(status.via);
      if (!status.ready) {
        setPhase("setup");
        return;
      }
      let stream: MediaStream;
      try {
        // Until macOS lets Plural use the microphone, the page hears silence rather than an error.
        if (window.plural?.microphone && !(await window.plural.microphone())) throw new DOMException("microphone", "NotAllowedError");
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch {
        if (wanted.current !== mine) return;
        setMessage(t("Plural cannot use the microphone. Allow it in System Settings, Privacy and security."));
        setPhase("error");
        return;
      }
      if (wanted.current !== mine) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const context = new AudioContext();
      if (context.state === "suspended") await context.resume().catch(() => undefined);
      if (wanted.current !== mine) {
        stream.getTracks().forEach((track) => track.stop());
        void context.close();
        return;
      }
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => event.data.size > 0 && chunks.push(event.data);
      const state = { recorder, stream, context, frame: 0, timer: setTimeout(() => stop(), MAX_MS), started: performance.now(), keep: true, chunks };
      live.current = state;
      recorder.onstop = () => {
        teardown();
        live.current = null;
        setLevels(Array(BARS).fill(0));
        if (state.keep && chunks.length > 0) void finish(chunks, recorder.mimeType);
        else setPhase("idle");
      };
      let last = 0;
      const tick = (now: number) => {
        state.frame = requestAnimationFrame(tick);
        if (now - last < 50) return;
        last = now;
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
        const level = Math.min(1, Math.sqrt(sum / samples.length) * 4.5);
        setLevels((current) => [...current.slice(1), level]);
        setElapsed(now - state.started);
      };
      state.frame = requestAnimationFrame(tick);
      recorder.start(250);
      setElapsed(0);
      setPhase("recording");
    })();
  };

  const stop = () => {
    // Let go before the microphone was open: nothing was said yet.
    if (live.current === null && phaseRef.current === "starting") cancel();
    else if (live.current?.recorder.state === "recording") live.current.recorder.stop();
  };

  const cancel = () => {
    wanted.current++;
    if (live.current) {
      live.current.keep = false;
      stop();
    }
    setPhase("idle");
  };

  const toggle = () => (phaseRef.current === "recording" ? stop() : phaseRef.current === "starting" ? cancel() : start());
  const dismiss = () => {
    setMessage(null);
    setPhase("idle");
  };

  return { phase, levels, elapsed, message, via, start, stop, cancel, toggle, dismiss };
}
