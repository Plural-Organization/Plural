// The app's languages. English text is the key; a language without a translation for a string
// shows the English, so nothing breaks while translations catch up. `{name}` marks a value.
import { useSyncExternalStore } from "react";
import { kk } from "./kk";
import { ru } from "./ru";
import { zh } from "./zh";
import { trackSetting } from "~/lib/analytics";

export type Lang = "en" | "ru" | "kk" | "zh";

export const LANGUAGES: { value: Lang; label: string; native: string }[] = [
  { value: "en", label: "English", native: "English" },
  { value: "ru", label: "Russian", native: "Русский" },
  { value: "kk", label: "Kazakh", native: "Қазақша" },
  { value: "zh", label: "Chinese", native: "中文" },
];

const DICTS: Record<Lang, Record<string, string>> = { en: {}, ru, kk, zh };
const KEY = "plural.desktop.lang";

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "ru" || saved === "kk" || saved === "zh") return saved;
  } catch {
    // Falls back to the system language.
  }
  const system = (navigator.language || "en").toLowerCase();
  if (system.startsWith("ru")) return "ru";
  if (system.startsWith("kk")) return "kk";
  if (system.startsWith("zh")) return "zh";
  return "en";
}

let current: Lang = initial();
const listeners = new Set<() => void>();
document.documentElement.lang = current;

export function lang(): Lang {
  return current;
}

export function setLang(next: Lang): void {
  if (next !== current) trackSetting("language");
  current = next;
  document.documentElement.lang = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Applies until the window closes.
  }
  listeners.forEach((listener) => listener());
}

/** Re-renders a component (the app root) when the language changes. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/** The text in the current language, with `{name}` values filled in. */
export function t(text: string, values?: Record<string, string | number>): string {
  const translated = DICTS[current][text] ?? text;
  if (!values) return translated;
  return translated.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
