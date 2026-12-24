// Pictures, voice messages and files in a channel's chat (ADR 0026): made ready on this computer,
// uploaded when the message is sent, and fetched once when shown.
import { useEffect, useState } from "react";
import type { NewAttachment } from "@plural/client";
import { lang, t } from "~/i18n";
import { hub } from "./hub";

export const MAX_BYTES = 5 * 1024 * 1024;
/** A voice message ends itself after this long, well under that size: the microphone does not stay on by mistake. */
export const MAX_VOICE_MS = 5 * 60_000;
const PICTURE_SIDE = 2560;
const WAVE_STEPS = 48;

/** Something picked or recorded, ready to upload with the next message. */
export interface Pending {
  key: string;
  file: NewAttachment;
  /** A local address to show it before it is sent. */
  preview: string | null;
  size: number;
}

function base64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let text = "";
  for (let at = 0; at < view.length; at += 0x8000) text += String.fromCharCode(...view.subarray(at, at + 0x8000));
  return btoa(text);
}

const key = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

/** A picture too large to send is made smaller; any other file must already fit. */
async function picture(file: File): Promise<Pending> {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  let blob: Blob = file;
  // A GIF made smaller would stop moving: it is sent as it is, or not at all.
  if (file.type !== "image/gif" && (file.size > MAX_BYTES || Math.max(width, height) > PICTURE_SIDE * 1.5)) {
    const scale = Math.min(1, PICTURE_SIDE / Math.max(width, height));
    width = Math.round(width * scale);
    height = Math.round(height * scale);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
    blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
  }
  bitmap.close();
  if (blob.size > MAX_BYTES) throw new Error(t("{name} is larger than 5 MB.", { name: file.name }));
  const mime = blob.type || file.type;
  return {
    key: key(),
    size: blob.size,
    preview: URL.createObjectURL(blob),
    file: { kind: "image", name: blob === file ? file.name : file.name.replace(/\.[^.]+$/, "") + ".webp", mime, data: base64(await blob.arrayBuffer()), width, height },
  };
}

export async function prepare(file: File): Promise<Pending> {
  if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return picture(file);
  if (file.size > MAX_BYTES) throw new Error(t("{name} is larger than 5 MB.", { name: file.name }));
  if (file.size === 0) throw new Error(t("{name} is empty.", { name: file.name }));
  const mime = /^[a-z]+\/[A-Za-z0-9.+-]+$/.test(file.type) ? file.type : "application/octet-stream";
  return {
    key: key(),
    size: file.size,
    preview: null,
    file: { kind: mime.startsWith("audio/") ? "audio" : "file", name: file.name.slice(0, 200) || "file", mime, data: base64(await file.arrayBuffer()) },
  };
}

/** A voice message being recorded: its loudness so far, to draw, and a way to finish or drop it. */
export interface Recording {
  levels: () => number[];
  elapsed: () => number;
  stop: () => Promise<Pending>;
  cancel: () => void;
}

export async function record(): Promise<Recording> {
  if (window.plural?.microphone && !(await window.plural.microphone())) throw new DOMException("microphone", "NotAllowedError");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContext();
  // Made after an await, it may start asleep, and then the waveform stays flat.
  if (context.state === "suspended") await context.resume().catch(() => undefined);
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : {});
  const chunks: Blob[] = [];
  const levels: number[] = [];
  const samples = new Uint8Array(analyser.fftSize);
  const began = performance.now();
  recorder.ondataavailable = (event) => chunks.push(event.data);
  recorder.start(250);
  const sampling = setInterval(() => {
    analyser.getByteTimeDomainData(samples);
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128));
    levels.push(Math.min(100, Math.round((peak / 128) * 180)));
  }, 100);
  const close = () => {
    clearInterval(sampling);
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
  };
  return {
    levels: () => levels,
    elapsed: () => (performance.now() - began) / 1000,
    cancel: () => {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
      close();
    },
    stop: () =>
      new Promise((resolve, reject) => {
        recorder.onstop = async () => {
          close();
          const blob = new Blob(chunks, { type: (recorder.mimeType || "audio/webm").split(";")[0] });
          if (blob.size > MAX_BYTES) return reject(new Error(t("That voice message is too long.")));
          // Silence all through: the system gave no sound, so sending it would only send nothing.
          if (blob.size === 0 || (levels.length > 0 && Math.max(...levels) < 2)) return reject(new Error(t("The microphone heard nothing. Check which one is chosen in System Settings, Sound.")));
          const duration = (performance.now() - began) / 1000;
          resolve({ key: key(), size: blob.size, preview: URL.createObjectURL(blob), file: { kind: "audio", name: "voice-message.webm", mime: blob.type, data: base64(await blob.arrayBuffer()), durationS: Math.round(duration * 10) / 10, waveform: squeeze(levels, WAVE_STEPS) } });
        };
        recorder.stop();
      }),
  };
}

/** `levels` in `steps` buckets, each the loudest of its part. */
export function squeeze(levels: number[], steps: number): number[] {
  if (levels.length === 0) return [];
  return Array.from({ length: Math.min(steps, levels.length) }, (_, index) => {
    const from = Math.floor((index * levels.length) / Math.min(steps, levels.length));
    const to = Math.max(from + 1, Math.floor(((index + 1) * levels.length) / Math.min(steps, levels.length)));
    return Math.max(...levels.slice(from, to));
  });
}

const loaded = new Map<string, Promise<string>>();
// What may stand at an address of the app: a page or a drawing opened there would run its scripts as the app.
const HARMLESS = /^(image\/(png|jpeg|gif|webp)|audio\/[a-z0-9.+-]+)$/i;

/** A local address for an attachment's bytes, fetched once per window; with `latest`, of the last version of its file,
 * fetched again when that number changes. */
function addressOf(id: string, latest?: number): Promise<string> {
  const known = latest === undefined ? id : `${id}?${latest}`;
  let found = loaded.get(known);
  if (found === undefined) {
    found = hub()
      .attachment(id, latest !== undefined)
      .then(({ mime, data }) => {
        const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
        return URL.createObjectURL(new Blob([bytes], { type: HARMLESS.test(mime) ? mime : "application/octet-stream" }));
      });
    found.catch(() => loaded.delete(known));
    loaded.set(known, found);
  }
  return found;
}

export async function attachmentBytes(id: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(await addressOf(id))).arrayBuffer());
}

/** Downloads it under its own name. */
export async function saveAttachment(id: string, name: string): Promise<void> {
  const link = document.createElement("a");
  link.href = await addressOf(id);
  link.download = name;
  link.click();
}

export function useAttachment(id: string, latest?: number): { url: string | null; error: boolean } {
  const [state, setState] = useState<{ url: string | null; error: boolean }>({ url: null, error: false });
  useEffect(() => {
    let alive = true;
    addressOf(id, latest).then(
      (url) => alive && setState({ url, error: false }),
      () => alive && setState({ url: null, error: true }),
    );
    return () => {
      alive = false;
    };
  }, [id, latest]);
  return state;
}

export function sizeOf(bytes: number): string {
  const size = (value: number) => new Intl.NumberFormat(lang(), { maximumFractionDigits: 1 }).format(value);
  if (bytes < 1024) return t("{size} B", { size: size(bytes) });
  if (bytes < 1024 * 1024) return t("{size} KB", { size: size(bytes / 1024) });
  return t("{size} MB", { size: size(bytes / 1024 / 1024) });
}

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
