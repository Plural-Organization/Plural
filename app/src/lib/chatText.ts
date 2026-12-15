// What a chat message's text is made of. People write to each other the way they write in any
// messenger: `code`, **bold**, a link, a block of code between fences. The text is cut into parts
// of those kinds; what is left between them is plain text, where names are marked as before.

export type ChatPart =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "block"; text: string; lang: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string }
  | { kind: "strike"; text: string }
  | { kind: "link"; text: string; href: string };

const FENCE = /```([A-Za-z0-9_+-]*)\n?([\s\S]*?)```/g;
// In order: code, bold, strike, italic, an address. Italic needs a letter or digit at both of its
// ends, so `2 * 3 * 4` and a path like a_b_c stay as written.
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])|(?<![\w_])_([^\s_](?:[^_\n]*[^\s_])?)_(?![\w_])|(https?:\/\/[^\s<>"'`]+)/g;
// What ends a sentence is not part of the address it follows.
const TRAILING = /[.,;:!?)\]}'"»]+$/;

function inline(text: string): ChatPart[] {
  const parts: ChatPart[] = [];
  let last = 0;
  const plain = (to: number) => {
    if (to > last) parts.push({ kind: "text", text: text.slice(last, to) });
  };
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    const [whole, code, bold, strike, star, under, address] = match;
    if (address !== undefined) {
      const tail = TRAILING.exec(address)?.[0] ?? "";
      // A closing bracket belongs to the address when it has the opening one inside it.
      const keep = tail.startsWith(")") && address.slice(0, -tail.length).includes("(") ? 1 : 0;
      const href = address.slice(0, address.length - tail.length + keep);
      plain(at);
      parts.push({ kind: "link", text: href, href });
      last = at + href.length;
      continue;
    }
    plain(at);
    if (code !== undefined) parts.push({ kind: "code", text: code });
    else if (bold !== undefined) parts.push({ kind: "bold", text: bold });
    else if (strike !== undefined) parts.push({ kind: "strike", text: strike });
    else parts.push({ kind: "italic", text: (star ?? under)! });
    last = at + whole.length;
  }
  plain(text.length);
  return parts;
}

/** The parts of a message, in order. Text inside code is never read for anything else. */
export function chatParts(text: string): ChatPart[] {
  const parts: ChatPart[] = [];
  let last = 0;
  for (const match of text.matchAll(FENCE)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(...inline(text.slice(last, at)));
    parts.push({ kind: "block", lang: match[1] ?? "", text: (match[2] ?? "").replace(/\n$/, "") });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(...inline(text.slice(last)));
  return parts;
}
