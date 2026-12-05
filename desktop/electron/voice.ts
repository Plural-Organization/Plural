// Speech to text for the composer's mic. Two ways, in order: a Whisper endpoint (OpenAI or Groq)
// when this computer saved a key for one, else macOS's own recognizer through a small helper
// (native/speech.swift). The key stays in this process; the page only gets the text.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "electron";

export type VoiceVia = "openai" | "groq" | "macos";
export type VoiceStatus = { ready: boolean; via: VoiceVia | null };
export type VoiceResult = { ok: true; text: string; engine: "apple" | "whisper" } | { ok: false; problem: "setup" | "permission" | "language" | "failed"; message: string };

const WHISPER: Record<"openai" | "groq", { url: string; model: string; env: string }> = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "whisper-1", env: "OPENAI_API_KEY" },
  groq: { url: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3-turbo", env: "GROQ_API_KEY" },
};
const LOCALES: Record<string, string> = { en: "en-US", ru: "ru-RU", kk: "kk-KZ", zh: "zh-CN" };
const MAX_AUDIO = 20 * 1024 * 1024;

/** The keys `plural agent key` saved, read fresh each time so a key added in Settings counts at once. */
function savedKey(provider: "openai" | "groq"): string | null {
  const dir = process.env["PLURAL_DATA_DIR"] ? process.env["PLURAL_DATA_DIR"].replace(/^~/, homedir()) : join(homedir(), ".plural");
  try {
    const data = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8")) as { keys?: Record<string, unknown> };
    const key = data.keys?.[provider];
    if (typeof key === "string" && key.trim() !== "") return key.trim();
  } catch {
    // No saved keys yet.
  }
  const env = process.env[WHISPER[provider].env];
  return env && env.trim() !== "" ? env.trim() : null;
}

function helper(): string | null {
  if (process.platform !== "darwin") return null;
  const path = app.isPackaged ? join(process.resourcesPath, "plural-speech") : join(__dirname, "plural-speech");
  // The helper runs as its own responsible process, so macOS asks for speech permission in its
  // name, in development too. PLURAL_SPEECH=off turns it off.
  if (process.env["PLURAL_SPEECH"] === "off") return null;
  return existsSync(path) ? path : null;
}

export function voiceStatus(): VoiceStatus {
  // macOS speech first: free and on this Mac. A Whisper key covers what it cannot.
  if (helper()) return { ready: true, via: "macos" };
  if (savedKey("openai")) return { ready: true, via: "openai" };
  if (savedKey("groq")) return { ready: true, via: "groq" };
  return { ready: false, via: null };
}

export async function transcribe(audio: Uint8Array, lang: string): Promise<VoiceResult> {
  if (!(audio instanceof Uint8Array) || audio.byteLength === 0 || audio.byteLength > MAX_AUDIO) return { ok: false, problem: "failed", message: "The recording is empty or too long." };
  const language = LOCALES[lang] ? lang : "en";
  const path = helper();
  if (path) {
    const result = await onDevice(path, audio, LOCALES[language] ?? "en-US");
    // A language macOS cannot hear (Kazakh on most Macs) goes to Whisper when there is a key.
    if (result.ok || result.problem !== "language") return result;
    for (const provider of ["openai", "groq"] as const) {
      const key = savedKey(provider);
      if (key) return whisper(provider, key, audio, language);
    }
    // macOS has no Kazakh recogniser; most people writing in Kazakh here also speak Russian.
    if (language === "kk") return onDevice(path, audio, "ru-RU");
    return result;
  }
  for (const provider of ["openai", "groq"] as const) {
    const key = savedKey(provider);
    if (key) return whisper(provider, key, audio, language);
  }
  return { ok: false, problem: "setup", message: "No speech service is set up." };
}

async function whisper(provider: "openai" | "groq", key: string, audio: Uint8Array, language: string): Promise<VoiceResult> {
  const form = new FormData();
  form.append("file", new Blob([audio], { type: "audio/wav" }), "speech.wav");
  form.append("model", WHISPER[provider].model);
  form.append("language", language);
  form.append("response_format", "json");
  try {
    const response = await fetch(WHISPER[provider].url, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(60_000) });
    if (response.status === 401 || response.status === 403) return { ok: false, problem: "setup", message: `The ${provider === "openai" ? "OpenAI" : "Groq"} key was not accepted.` };
    if (!response.ok) return { ok: false, problem: "failed", message: `${provider === "openai" ? "OpenAI" : "Groq"} answered ${response.status}.` };
    const body = (await response.json()) as { text?: unknown };
    return { ok: true, text: typeof body.text === "string" ? body.text.trim() : "", engine: "whisper" };
  } catch (error) {
    return { ok: false, problem: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

async function onDevice(path: string, audio: Uint8Array, locale: string): Promise<VoiceResult> {
  const dir = await mkdtemp(join(tmpdir(), "plural-speech-"));
  const file = join(dir, "speech.wav");
  try {
    await writeFile(file, audio);
    const out = await new Promise<string>((resolve) => {
      execFile(path, [file, locale], { timeout: 90_000 }, (_error, stdout) => resolve(String(stdout)));
    });
    const last = out.trim().split("\n").pop() ?? "";
    let parsed: { text?: string; error?: string; message?: string } = {};
    try {
      parsed = JSON.parse(last) as typeof parsed;
    } catch {
      return { ok: false, problem: "failed", message: "macOS speech stopped without an answer." };
    }
    if (typeof parsed.text === "string") return { ok: true, text: parsed.text.trim(), engine: "apple" };
    if (parsed.error === "permission") return { ok: false, problem: "permission", message: "Speech recognition is off for Plural in System Settings." };
    if (parsed.error === "language") return { ok: false, problem: "language", message: `macOS speech does not support ${locale} on this Mac.` };
    return { ok: false, problem: "failed", message: parsed.message ?? "macOS speech could not read the recording." };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
