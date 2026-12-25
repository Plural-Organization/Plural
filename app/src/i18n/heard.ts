// Translates a sentence that arrives as ready English: from the client library, the engine or the hub.
// The app has only its words, so it is matched against the known sentences and said again in the
// language of the app, with the same names and numbers in it.
import { lang, t } from ".";
import { FROM_CLIENT, FROM_ENGINE, FROM_HUB } from "./heardTexts";

/** Values that are such a sentence themselves. The others are names, commands and what people wrote: those stay as they are. */
const SENTENCES = new Set(["error", "reason", "problem", "detail"]);

interface Pattern {
  text: string;
  names: string[];
  match: RegExp;
  /** How much of it is its own words: of two that match, the one that says more is meant. */
  words: number;
}

let patterns: Pattern[] | null = null;

function known(): Pattern[] {
  patterns ??= [...FROM_CLIENT, ...FROM_ENGINE, ...FROM_HUB]
    .filter((text) => /\{\w+\}/.test(text))
    .map((text) => {
      const names: string[] = [];
      const source = text
        .split(/(\{\w+\})/)
        .map((part) => {
          const name = /^\{(\w+)\}$/.exec(part)?.[1];
          if (name === undefined) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          names.push(name);
          return "([\\s\\S]+?)";
        })
        .join("");
      return { text, names, match: new RegExp(`^${source}$`), words: text.replace(/\{\w+\}/g, "").length };
    })
    .sort((a, b) => b.words - a.words);
  return patterns;
}

function sentence(text: string): string | null {
  const own = t(text);
  if (own !== text) return own;
  for (const { text: template, names, match } of known()) {
    const found = match.exec(text);
    if (found === null) continue;
    const values = names.map((name, index): [string, string | number] => {
      const value = found[index + 1]!;
      return [name, SENTENCES.has(name) ? heard(value) : /^\d{1,9}$/.test(value) ? Number(value) : value];
    });
    return t(template, Object.fromEntries(values));
  }
  return null;
}

/** The sentence in the app's language, or as it came when it is not one the app knows. */
export function heard(text: string): string {
  if (lang() === "en" || text.trim() === "") return text;
  // A notice said again and again carries its count at the end.
  const [, said = text, times = ""] = / ×\d+$/.test(text) ? (/^([\s\S]*)( ×\d+)$/.exec(text) ?? []) : [];
  const whole = sentence(said);
  if (whole !== null) return whole + times;
  // Several at once stand one to a line.
  return said.includes("\n") ? said.split("\n").map((line) => sentence(line) ?? line).join("\n") + times : text;
}
