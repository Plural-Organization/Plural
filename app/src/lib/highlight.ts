// Colours for code, from highlight.js as the terminal client uses it. Loaded on its own, when a diff first needs it.
import hljs from "highlight.js/lib/common";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import protobuf from "highlight.js/lib/languages/protobuf";
import type { Token } from "./diff";

hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("protobuf", protobuf);

/** File endings highlight.js does not know as a name of the language. */
const ENDINGS: Record<string, string> = { proto: "protobuf", vue: "xml", svelte: "xml", mts: "typescript", cts: "typescript", pyi: "python", mod: "go", tf: "ini", env: "ini", conf: "ini", bash: "bash", bazel: "python" };

/** highlight.js names many kinds of token; a kind that is not here keeps the text's own colour. */
const COLORS: Record<string, string> = {
  keyword: "keyword",
  built_in: "type",
  type: "type",
  class: "type",
  literal: "number",
  number: "number",
  string: "string",
  regexp: "string",
  symbol: "string",
  char: "string",
  comment: "comment",
  quote: "comment",
  doctag: "comment",
  meta: "comment",
  title: "title",
  section: "title",
  attr: "property",
  attribute: "property",
  property: "property",
  "selector-class": "property",
  "selector-id": "property",
  tag: "keyword",
  name: "keyword",
  "selector-tag": "keyword",
};

export function languageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (/^(dockerfile|makefile)/.test(name)) return name.startsWith("d") ? "dockerfile" : "makefile";
  const ending = name.slice(name.lastIndexOf(".") + 1);
  const language = ENDINGS[ending] ?? ending;
  return hljs.getLanguage(language) === undefined ? null : language;
}

function colorOf(stack: string[]): string | null {
  for (let at = stack.length - 1; at >= 0; at--) {
    const color = COLORS[stack[at]!.split(/[ .]/)[0]!.replace(/^hljs-|_$/g, "")];
    if (color !== undefined) return color;
  }
  return null;
}

/** The colours of each line. The code is read as one text, so a comment or a string over several lines stays one. */
export function highlight(lines: string[], language: string): Token[][] {
  const { value } = hljs.highlight(lines.join("\n"), { language, ignoreIllegals: true });
  const found: Token[][] = [[]];
  const stack: string[] = [];
  for (const match of value.matchAll(/<span class="([^"]*)">|<\/span>|([^<]+)/g)) {
    if (match[1] !== undefined) stack.push(match[1]);
    else if (match[2] === undefined) stack.pop();
    else {
      const color = colorOf(stack);
      // An escaped character is one character of the line.
      match[2].replace(/&(?:lt|gt|amp|quot|#x27);/g, "_").split("\n").forEach((part, index) => {
        if (index > 0) found.push([]);
        if (part !== "") found.at(-1)!.push({ length: part.length, color });
      });
    }
  }
  return found;
}
