// The app's languages. English text is the key; a language without a translation for a string
// shows the English, so nothing breaks while translations catch up. `{name}` marks a value.
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from "react";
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

// The order a word's forms are written in `{count:file|files}`: the language's plural categories,
// as CLDR orders them. Russian needs three ("файл|файла|файлов"), English two, Chinese one.
const CATEGORY_ORDER = ["zero", "one", "two", "few", "many", "other"];
const plurals = new Map<Lang, { rules: Intl.PluralRules; order: string[] }>();

function form(language: Lang, count: number, forms: string[]): string {
  let known = plurals.get(language);
  if (known === undefined) {
    const rules = new Intl.PluralRules(language);
    const found = rules.resolvedOptions().pluralCategories;
    known = { rules, order: CATEGORY_ORDER.filter((category) => found.includes(category as Intl.LDMLPluralRule)) };
    plurals.set(language, known);
  }
  const index = known.order.indexOf(known.rules.select(count));
  // A translation that gives fewer forms than the language has uses its last one for the rest.
  return forms[Math.min(Math.max(index, 0), forms.length - 1)] ?? "";
}

/** The text in the current language, with `{name}` values filled in. `{count:one|many}` picks the
 * word's form for the number in `count`, in the order of the language's plural categories. */
export function t(text: string, values?: Record<string, string | number>): string {
  const own = DICTS[current][text];
  // Text not translated yet is English, and takes English forms.
  const language = own === undefined ? "en" : current;
  const translated = own ?? text;
  if (!values) return translated;
  return translated
    .replace(/\{(\w+):([^{}]*)\}/g, (match, name: string, forms: string) => {
      const count = values[name];
      return typeof count === "number" ? form(language, count, forms.split("|")) : match;
    })
    .replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}

/**
 * `t` for a sentence with marked-up parts, such as a bold name: the whole sentence is translated, so a
 * language can put the parts where its grammar needs them.
 */
export function tx(text: string, values: Record<string, ReactNode>): ReactNode[] {
  const translated = DICTS[current][text] ?? text;
  return translated.split(/(\{\w+\})/g).map((part, index) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return name !== undefined && name in values ? createElement(Fragment, { key: index }, values[name]) : part;
  });
}
