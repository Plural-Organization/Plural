// Each `@name` of someone here shows in colour, in rooms and in channels alike: a name of several words
// included, the longest name that fits winning ("@Vlad Kudinov" over "@Vlad").
import { Fragment } from "react";
import { cn } from "~/lib/utils";

export interface MentionName {
  name: string;
  /** The reader themselves: marked brighter. */
  me: boolean;
}

export type MentionPart = { text: string; mention?: MentionName };

const BEFORE = /[\s(]/;
const AFTER = /[\s@,.!?:;)]/;

/** The text cut into plain runs and the mentions of `names` in it. */
export function mentionParts(text: string, names: readonly MentionName[]): MentionPart[] {
  const known = names.filter((item) => item.name.trim() !== "").sort((a, b) => b.name.length - a.name.length);
  const parts: MentionPart[] = [];
  let plain = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !BEFORE.test(text[at - 1]!)) continue;
    const rest = text.slice(at + 1).toLowerCase();
    const found = known.find((item) => rest.startsWith(item.name.toLowerCase()) && (rest.length === item.name.length || AFTER.test(rest[item.name.length]!)));
    if (found === undefined) continue;
    if (at > plain) parts.push({ text: text.slice(plain, at) });
    const end = at + 1 + found.name.length;
    parts.push({ text: text.slice(at, end), mention: found });
    plain = end;
    at = end - 1;
  }
  if (plain < text.length) parts.push({ text: text.slice(plain) });
  return parts;
}

export function Mentioned({ text, names }: { text: string; names: readonly MentionName[] }) {
  if (names.length === 0 || !text.includes("@")) return <>{text}</>;
  return (
    <>
      {mentionParts(text, names).map((part, index) =>
        part.mention === undefined ? (
          <Fragment key={index}>{part.text}</Fragment>
        ) : (
          <span key={index} className={cn("rounded px-0.5 font-medium", part.mention.me ? "bg-warning/25 text-foreground" : "bg-primary/15 text-primary")}>
            {part.text}
          </span>
        ),
      )}
    </>
  );
}
